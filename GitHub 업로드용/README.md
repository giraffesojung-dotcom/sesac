# 몇시부터 — 약속 준비 시작 시간 계산기 (MVP)

기획서 v1.0 기준 구현. 약속 일시·만나는 사람·약속 유형·이동 시간으로 **준비 시작 / 출발 / 예상 도착 시간**을 자동 계산합니다.

## Vercel 배포

1. 이 폴더를 GitHub 레포에 푸시합니다.
2. Vercel → **Add New → Project → Import** 로 레포를 선택합니다.
   - Framework Preset: **Other** (자동 감지 그대로)
   - Build / Output / Install 설정은 비워 둡니다. `vercel.json`이 `public/`을 정적 파일로 지정합니다.
3. **Environment Variables** 에 `KAKAO_REST_API_KEY` = 카카오 REST API 키를 넣고 **Deploy**.
   - 키를 나중에 넣거나 바꾸면 **Redeploy** 해야 반영됩니다.
   - 키가 없어도 배포는 되고, 이동 시간 직접 입력만 쓸 수 있습니다.
4. 카카오디벨로퍼스 앱에서 **카카오맵 사용 설정을 ON** 으로 켜 둡니다. (REST API는 도메인 등록이 필요 없습니다)

현재 위치 기능은 HTTPS에서만 동작하는데, Vercel 주소는 기본이 HTTPS라 그대로 쓸 수 있습니다.

## 로컬 실행

```bash
cp .env.example .env     # KAKAO_REST_API_KEY 입력 (없어도 실행 가능)
npm start                # http://localhost:5173  (Node 18+, 설치할 패키지 없음)
```

## 구조

```
public/                  정적 파일 (Vercel이 그대로 서빙)
  index.html
  css/styles.css
  js/core.js             계산·검증 순수 로직 (5장 계산, KST, 8장 상태, 시간대)
  js/api.js              /api 호출, 최신 요청만 반영
  js/place-search.js     장소 검색 드롭다운
  js/app.js              화면 상태·렌더링·이벤트
api/index.js             Vercel 함수 — /api/* 전부 처리 (vercel.json rewrite)
lib/kakao.js             카카오 API 프록시 로직 (Vercel 함수와 로컬 서버가 공유)
server.js                로컬 개발 서버 (배포에는 쓰이지 않음)
vercel.json              출력 폴더(public)와 /api rewrite
tests/                   core / server / e2e 테스트
```

API 키는 서버(Vercel 함수)에만 있고 브라우저에는 전달되지 않습니다. 브라우저는 `/api/health`, `/api/places`, `/api/reverse`, `/api/route`만 호출합니다.

## 테스트

```bash
npm test                                                     # 계산 로직 + 프록시 (가짜 카카오 서버)
npm i --no-save playwright && npx playwright install chromium  # 처음 한 번
npm run test:e2e                                             # 브라우저 검수 TC-01~16 + 추가 시나리오
```

## 지도 API (2026-12 확인)

| 기능 | API | 무료 일간 쿼터 | 시간 지정 |
|---|---|---|---|
| 장소 검색 | 카카오맵 키워드로 장소 검색 | 100,000 | - |
| 현재 위치 주소 | 카카오맵 좌표로 주소 변환 | 문서 확인 | - |
| 대중교통 | 카카오맵 대중교통 경로 조회 | 1,000 | 미지원 → "현재 시각 기준" 안내 |
| 도보 | 카카오맵 도보 경로 조회 | 1,000 | 미지원 → "현재 시각 기준" 안내 |
| 자동차 | 카카오모빌리티 길찾기 / 미래 운행 정보 길찾기 | 10,000 / 5,000 | 지원 |

- 카카오맵 무료 쿼터는 개발자 계정에서 처음 카카오맵을 활성화한 앱에만 제공됩니다. 초과 시 429 → 화면에서 직접 입력 안내.
- 카카오모빌리티는 상업적 목적이면 무료 쿼터 내라도 사전 제휴 계약이 필요하다고 안내하고 있습니다.
- 카카오맵 API 결과는 저장해 쓸 수 없어서, 기본 출발지는 검색어 + 장소 ID만 저장하고 앱을 열 때 다시 검색해 복원합니다.

## 제안 정책으로 구현한 부분 (확정 전 검토 필요)

- 가중치 −180~+180분 / 5분 단위, 직접 입력 0~1440분 정수
- 여러 경로 중 최단 소요 시간 선택 (도보는 단일 경로)
- 자동차 미래 시점: 현재 소요 시간으로 출발 시각을 역산해 미래 운행 정보로 한 번 더 조회 (호출 2회)
- 같은 장소: 같은 장소 ID이거나 30m 이내 → "같은 장소로 확인" 버튼으로 0분 적용
- 일러스트 시간대: 준비 시작 05~11시 아침, 12~17시 해질녘, 그 외 밤 (결과 전에는 아침)
- 상태 안내 색: 준비 시작 시간이 되면 초록, 예상 출발 시간이 지나면 빨강
- 설정은 브라우저 localStorage (`ready.kst.v2`)에 저장
