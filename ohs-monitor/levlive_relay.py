# -*- coding: utf-8 -*-
"""
레벨러 실시간 카메라 중계 (2026-12-09)

왜 필요한가
- 한줌 실시간 화면(38080 /leveling-defect-live)은 AI 서버(12080)의 스냅샷 이미지를 0.25초마다
  새로 받아 <img>에 갈아 끼우는 방식이다(카메라 실측 약 4.7fps). 이미지 주소가 http라서
  https인 우리 화면(vercel)에서는 브라우저가 막는다(혼합 콘텐츠).
- 그래서 개발 PC(https, Tailscale Funnel)가 대신 받아서 넘겨준다. 한줌 서버·소스는 건드리지 않는다(읽기만).

한줌 소스에서 확인한 구조 (ohsung-frontend src/api/index.js, LevelingDefectLive*.jsx)
- 이미지: 38080 /api/leveling/live/{cam}/stream-url-v2 가 12080 서명 URL(exp/sig, 1시간)을 준다.
  그 URL을 그대로 GET하면 '판정 그림이 이미 그려진(burn-in)' JPEG 한 장이 온다
  (laserline draw_profile: ROI·레이저선·이상구간·잔차그래프). 판 없음/녹화 꺼짐이면 오류 응답.
- 숫자: 38080 /api/leveling/live/{cam}/flatness2-status (백엔드가 AI 서버 X-API-Key로 대신 호출).
  이미지와 숫자는 따로 오므로 같은 순간이 아닐 수 있다(최대 1초 차). plateId로 맞춰 본다.

설계 (AI 서버 부담을 한줌 화면 1대 수준으로 고정)
- 보는 사람이 몇 명이든 위로는 '최근 프레임 1장'만 받는다: 종류별 캐시 + 잠금.
  프레임은 FRAME_TTL(0.2초), 상태는 STATUS_TTL(0.8초) 동안 재사용 → 위쪽 요청은 최대 초당 5장/1.25회.
- 아무도 안 보면 아무것도 안 한다(백그라운드 반복 없음, 요청이 올 때만 받음).
- 해상도는 그대로(1280x720) 두고 JPEG 품질만 70으로 다시 저장해 크기를 약 1/4로 줄인다(원본 약 140~240KB → 30~60KB).
  Funnel 경유 전송이 초당 수십 KB 수준이라 원본 그대로면 1장에 6~13초 걸림(12/9 실측). 선·글씨는 육안상 차이 없음.
  원본 바이트가 필요하면 hq=True. 다시 저장은 프레임당 1번만(보는 사람 수와 무관).
- 서명 URL은 만료 2분 전 또는 403이면 다시 발급.
"""
import json
import threading
import time
import urllib.error
import urllib.request

try:
    from PIL import Image  # 서비스가 이미 쓰는 pillow
except Exception:  # noqa: BLE001
    Image = None

UA = {"User-Agent": "ohsung-levlive-relay"}
FRAME_TTL = 0.2
STATUS_TTL = 0.8
FAIL_BACKOFF = 1.0   # 위쪽이 오류(판 없음 등)면 1초 동안은 다시 묻지 않음
TIMEOUT = 4
JPEG_Q, MAX_W = 70, 1280

# 허용 목록: 종류 → (카메라, URL 발급 경로, 상태 경로)
KINDS = {
    "flat":    (2, "stream-url-v2", "flatness2-status"),   # 평탄도 v2 (laserline 판정 그림)
    "flatraw": (2, "stream-url",    "flatness2-status"),   # 평탄도 카메라 원본
    "scratch": (1, "stream-url-defect2", "defect2-status"),  # 흠집 검사
}


class _Slot:
    def __init__(self):
        self.lock = threading.Lock()
        self.data = None      # bytes 또는 dict
        self.small = None     # (원본, 품질 70으로 다시 저장한 프레임)
        self.at = 0.0         # 받은 시각(epoch)
        self.fed = 0.0        # 단면 저장이 마지막으로 받아 준 시각
        self.err = None       # 마지막 오류 문구
        self.err_at = 0.0
        self.upstream = 0     # 위쪽 실제 요청 수(점검용)


class LevLive:
    def __init__(self, vision_src: str):
        self.src = vision_src.rstrip("/")
        self.urls = {}            # kind → (url, exp)
        self.url_lock = threading.Lock()
        self.frames = {k: _Slot() for k in KINDS}
        self.status = {k: _Slot() for k in KINDS}

    # ---- 서명 URL ----
    def _signed(self, kind, force=False):
        cam, path, _ = KINDS[kind]
        with self.url_lock:
            u = self.urls.get(kind)
            if u and not force and u[1] - time.time() > 120:
                return u[0]
            req = urllib.request.Request(f"{self.src}/api/leveling/live/{cam}/{path}", headers=UA)
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                j = json.loads(r.read().decode("utf-8"))
            url, exp = j.get("url"), float(j.get("expiresAt") or (time.time() + 1800))
            if not url:
                raise RuntimeError("no url")
            self.urls[kind] = (url, exp)
            return url

    def _get(self, url):
        sep = "&" if "?" in url else "?"
        req = urllib.request.Request(f"{url}{sep}_={int(time.time() * 1000)}", headers=UA)
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.read(), (r.headers.get("Content-Type") or "")

    @staticmethod
    def _shrink(body):
        if Image is None:
            return body
        try:
            import io
            im = Image.open(io.BytesIO(body)); im.draft('RGB', (MAX_W, MAX_W)); im = im.resize((MAX_W, round(im.height * MAX_W / im.width))) if im.width > MAX_W else im
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            out = io.BytesIO()
            im.save(out, "JPEG", quality=JPEG_Q, optimize=True)
            b = out.getvalue()
            return b if len(b) < len(body) else body
        except Exception:  # noqa: BLE001
            return body

    # ---- 프레임 ----
    def frame(self, kind, hq=False):
        """(jpeg bytes | None, 정보 dict). 여러 명이 동시에 불러도 위로는 한 번만 받는다."""
        if kind not in KINDS:
            raise KeyError(kind)
        s = self.frames[kind]
        with s.lock:
            now = time.time()
            # 12/24: 단면 저장(grab)이 이미 받고 있으면 그 그림을 같이 씀 → 보는 사람 때문에 위쪽 요청이 늘지 않음
            if s.data is not None and now - s.at < (0.8 if now - s.fed < 2 else FRAME_TTL):
                return (s.data if hq else self._small(s)), self._info(s, now, cached=True)
            if s.err and now - s.err_at < FAIL_BACKOFF:
                return None, self._info(s, now, cached=True)
            try:
                for attempt in (0, 1):
                    try:
                        s.upstream += 1
                        body, ctype = self._get(self._signed(kind, force=attempt == 1))
                        break
                    except urllib.error.HTTPError as e:
                        if e.code == 403 and attempt == 0:
                            continue  # 서명 만료 → 새로 발급해서 한 번 더
                        raise
                if not ctype.startswith("image/") or len(body) < 500:
                    raise RuntimeError("no frame")  # 판 없음·녹화 꺼짐이면 이미지가 아님
                s.data, s.small, s.at, s.err = body, None, time.time(), None
                return (s.data if hq else self._small(s)), self._info(s, time.time(), cached=False)
            except Exception as e:  # noqa: BLE001
                s.err, s.err_at = self._why(e), time.time()
                return None, self._info(s, time.time(), cached=False)

    def _small(self, s):
        """작게 줄인 그림은 보는 사람이 있을 때만 만듦(단면 저장에는 필요 없음)."""
        d, sm = s.data, s.small
        if sm is None or sm[0] is not d:
            sm = s.small = (d, self._shrink(d))
        return sm[1]

    def grab(self, kind):
        """단면 저장용: 앞 요청을 기다리지 않고 새 그림 1장을 받음(겹쳐 받는 수와 초당 횟수는 부르는 쪽이 제한). (jpeg | None, 받은 시각)"""
        s = self.frames[kind]
        if s.err and time.time() - s.err_at < FAIL_BACKOFF:
            return None, None
        try:
            for attempt in (0, 1):
                try:
                    s.upstream += 1
                    body, ctype = self._get(self._signed(kind, force=attempt == 1))
                    break
                except urllib.error.HTTPError as e:
                    if e.code == 403 and attempt == 0:
                        continue
                    raise
            if not ctype.startswith("image/") or len(body) < 500:
                raise RuntimeError("no frame")
            at = time.time()
            if at > s.at:
                s.data, s.at, s.fed, s.err = body, at, at, None
            return body, at
        except Exception as e:  # noqa: BLE001
            s.err, s.err_at = self._why(e), time.time()
            return None, None

    @staticmethod
    def _why(e):
        if isinstance(e, urllib.error.HTTPError):
            return f"upstream {e.code}"
        return str(e)[:80] or e.__class__.__name__

    @staticmethod
    def _info(s, now, cached):
        return {"age": round(now - s.at, 2) if s.at else None, "err": s.err, "cached": cached,
                "frameAt": s.at or None, "upstream": s.upstream}

    # ---- 판정 숫자 ----
    def state(self, kind):
        if kind not in KINDS:
            raise KeyError(kind)
        cam, _, spath = KINDS[kind]
        s = self.status[kind]
        with s.lock:
            now = time.time()
            if s.data is None or now - s.at >= STATUS_TTL:
                try:
                    s.upstream += 1
                    req = urllib.request.Request(f"{self.src}/api/leveling/live/{cam}/{spath}", headers=UA)
                    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                        s.data = json.loads(r.read().decode("utf-8") or "{}")
                    s.at, s.err = time.time(), None
                except Exception as e:  # noqa: BLE001
                    s.err, s.err_at = self._why(e), time.time()
            f = self.frames[kind]
            out = dict(s.data or {})
            out["_relay"] = {"statusAge": round(time.time() - s.at, 2) if s.at else None, "statusErr": s.err,
                             "frameAge": round(time.time() - f.at, 2) if f.at else None, "frameErr": f.err,
                             "serverTime": time.time()}
            return out
