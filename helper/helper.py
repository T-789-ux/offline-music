"""ตัวช่วยโหลดของตลับเพลง: รันบนคอมของคุณเอง แล้วให้แอปบนโทรศัพท์สั่งโหลดผ่าน Tailscale

ใช้: python helper.py
Listens on this computer only (127.0.0.1). `tailscale serve --bg localhost:8765`
makes it reachable from your own Tailscale devices, and from nowhere else.
"""
import json, os, re, shutil, subprocess, sys, tempfile, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = int(os.environ.get('TALUB_PORT', 8765))
APP = os.environ.get('TALUB_APP', 'https://t-789-ux.github.io')  # the only site allowed to call this
LIB = Path(__file__).resolve().parent / 'lib'
KEEP = 3600  # seconds before a finished file is removed
WORK = Path(tempfile.mkdtemp(prefix='talub-'))
jobs, lock, slots = {}, threading.Lock(), threading.Semaphore(2)


def update():
    """YouTube changes often, so get the newest yt-dlp at every start."""
    r = subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', '-U', '--target', str(LIB), 'yt-dlp'])
    if r.returncode:
        print('อัปเดต yt-dlp ไม่สำเร็จ จะใช้รุ่นที่มีอยู่')


def download(job, video):
    import yt_dlp
    folder = WORK / job['id']

    def hook(d):
        size = d.get('total_bytes') or d.get('total_bytes_estimate')
        if d['status'] == 'downloading' and size:
            job['progress'] = min(1, d.get('downloaded_bytes', 0) / size)
    options = {'format': 'ba[ext=m4a]/b[ext=mp4]', 'noplaylist': True, 'quiet': True, 'no_warnings': True, 'noprogress': True,
               'outtmpl': str(folder / 'audio.%(ext)s'), 'max_filesize': 300_000_000, 'progress_hooks': [hook]}
    with slots:
        try:
            with yt_dlp.YoutubeDL(options) as y:
                info = y.extract_info(f'https://www.youtube.com/watch?v={video}')
            job['path'] = next(folder.glob('audio.*'))
            job.update(title=info.get('title') or video, ext=job['path'].suffix[1:], state='done')
        except Exception as e:
            print('โหลดไม่สำเร็จ', video, e)
            job.update(state='failed', error=re.sub(r'\x1b\[[0-9;]*m', '', str(e))[:300])


def clean():
    now = time.time()
    with lock:
        for k in [k for k, j in jobs.items() if now - j['at'] > KEEP and j['state'] != 'working']:
            jobs.pop(k)
            shutil.rmtree(WORK / k, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    timeout = 60

    def head(self, code, kind='application/json', size=0):
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(size))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Vary', 'Origin')
        if self.headers.get('Origin') == APP:
            self.send_header('Access-Control-Allow-Origin', APP)
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.end_headers()

    def say(self, code, data):
        b = json.dumps(data).encode()
        self.head(code, size=len(b))
        self.wfile.write(b)

    def allowed(self):
        if self.headers.get('Origin') == APP:
            return True
        self.close_connection = True
        self.say(403, {'error': 'origin'})
        return False

    def do_OPTIONS(self):
        self.head(204)

    def do_POST(self):
        if not self.allowed():
            return
        size = int(self.headers.get('Content-Length') or 0)
        if self.path != '/jobs' or not 0 < size < 1000:
            self.close_connection = True
            return self.say(400, {'error': 'request'})
        try:
            video = json.loads(self.rfile.read(size))['id']
        except (ValueError, KeyError, TypeError):
            video = None
        if not isinstance(video, str) or not re.fullmatch(r'[\w-]{11}', video, re.ASCII):
            return self.say(400, {'error': 'id'})
        clean()
        job = {'id': uuid.uuid4().hex, 'state': 'working', 'progress': 0, 'at': time.time()}
        with lock:
            jobs[job['id']] = job
        threading.Thread(target=download, args=(job, video), daemon=True).start()
        self.say(200, {'job': job['id']})

    def do_GET(self):
        if not self.allowed():
            return
        if self.path == '/hello':
            return self.say(200, {'app': 'talub'})
        m = re.fullmatch(r'/jobs/([0-9a-f]{32})(/file)?', self.path)
        job = m and jobs.get(m[1])
        if not job:
            return self.say(404, {'error': 'job'})
        if not m[2]:
            return self.say(200, {k: job[k] for k in ('state', 'progress', 'title', 'ext', 'error') if k in job})
        if job['state'] != 'done':
            return self.say(409, {'error': 'state'})
        with open(job['path'], 'rb') as f:
            self.head(200, 'application/octet-stream', os.fstat(f.fileno()).st_size)
            shutil.copyfileobj(f, self.wfile)

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    if '--no-update' not in sys.argv:
        update()
    sys.path.insert(0, str(LIB))
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'พร้อมโหลดแล้ว (พอร์ต {PORT}) เปิดหน้าต่างนี้ค้างไว้', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        shutil.rmtree(WORK, ignore_errors=True)
