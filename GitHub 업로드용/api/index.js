// Vercel 함수: /api/* 요청을 모두 받아 카카오 API 프록시로 넘긴다.
// vercel.json 의 rewrite 가 /api/health → /api?path=health 처럼 경로를 전달한다.
// API 키는 Vercel 프로젝트 환경 변수 KAKAO_REST_API_KEY 에 설정한다.
import { handleApi } from '../lib/kakao.js';

export default {
  fetch(request) {
    return handleApi(request, process.env);
  },
};
