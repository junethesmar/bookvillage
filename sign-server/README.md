# 태블릿 서명부 QR 체크인 서버

`sign/`의 "QR로 받기"가 쓰는 Cloudflare Worker입니다. 이름과 서명은 브라우저에서 암호화되어 들어오고, 서버에는 풀 열쇠가 없습니다.

- 담당자 기기가 저장한 서명은 바로 지웁니다. 마감하거나 12시간이 지나면 모두 지웁니다.
- 배포: `npx wrangler deploy`
- 로컬 실행: `npx wrangler dev --var ORIGIN:http://localhost:8123`
