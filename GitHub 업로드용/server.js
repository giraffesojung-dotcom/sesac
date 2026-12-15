// 로컬 개발 서버 (Vercel 배포에는 쓰이지 않음)
// public/ 정적 파일 + /api/* 를 Vercel 함수와 같은 lib/kakao.js 로 처리한다.
//   npm start → http://localhost:5173
// .env 파일의 KAKAO_REST_API_KEY 를 읽는다. (이미 설정된 환경 변수가 우선)

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './lib/kakao.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
loadDotEnv(path.join(ROOT, '.env'));
const PORT = Number(process.env.PORT) || 5173;

function loadDotEnv(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

async function serveStatic(pathname, res) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : decodeURIComponent(pathname)));
  if (file.startsWith(PUBLIC + path.sep) && MIME[path.extname(file)]) {
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': 'no-cache' });
      return res.end(body);
    } catch { /* 404 */ }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);
  const response = await handleApi(new Request(url, { method: req.method }), process.env);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});

server.listen(PORT, () => {
  console.log(`약속 준비 시작 시간 계산기: http://localhost:${PORT}`);
  console.log(process.env.KAKAO_REST_API_KEY ? '  카카오 지도 API 연결됨 (장소 검색·대중교통·도보·자동차)' : '  KAKAO_REST_API_KEY 없음 → 이동 시간 직접 입력만 사용');
});
