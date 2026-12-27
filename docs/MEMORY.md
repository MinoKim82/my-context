# MEMORY

사용자와의 대화에서 나온 지속 사실을 모든 에이전트가 공유하기 위한 기억이다. 도구별 개인 메모리와는 별개로 버전 관리된다.

규칙 (자세한 내용은 [AGENTS.md](../AGENTS.md)):

- 항목 추가는 대화 맥락을 가진 메인 세션만 한다. 서브에이전트와 doc-keeper는 추가하지 않고, doc-keeper는 중복 정리와 분류만 한다.
- 형식: `- [YYYY-MM-DD] [user|feedback|project|reference] 내용 (Why: ..., How to apply: ...)`
- 비밀값과 개인 식별 정보는 쓰지 않는다. 결정과 근거는 ADR, 상태와 할 일은 PROGRESS에 적고 여기에는 중복해서 쓰지 않는다.

## 항목

- [2026-12-27] [project] 비공개 개인 프로젝트이며 라이선스는 미지정이다 (Why: 개인 컨텍스트와 OAuth 연동이 포함된 개인 도구로 운영하기 때문, How to apply: README 톤은 개인 운영 및 사용 중심으로 유지하고 공개 오픈소스 전제 문구를 넣지 않는다)
- [2026-12-28] [reference] 홈서버는 `ssh home`으로 접속되는 `linux/amd64`(x64) 환경이며 GitHub Actions로 GHCR Docker 이미지를 빌드하고 Doppler로 환경변수를 주입해 운영한다 (Why: 사용자가 원격 홈서버 배포 타깃과 시크릿 관리 도구를 확정함, How to apply: Dockerfile 및 release 워크플로 타깃을 `linux/amd64`로 두고 평문 `.env` 대신 Doppler 호스트 주입 기준으로 안내한다)
- [2026-12-28] [reference] Google OAuth 클라이언트는 기존 Google Cloud 프로젝트 `gworkspace-504909`에 생성된 앱을 사용한다 (Why: 사용자가 기존 OAuth 앱에 리다이렉트 URI를 추가해 쓰기로 확정함, How to apply: 새 Google Cloud 프로젝트 생성을 가정하지 않고 `gworkspace-504909`의 기존 클라이언트에 콜백 URI를 추가하는 기준으로 안내한다)


