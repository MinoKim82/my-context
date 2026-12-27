# MEMORY

사용자와의 대화에서 나온 지속 사실을 모든 에이전트가 공유하기 위한 기억이다. 도구별 개인 메모리와는 별개로 버전 관리된다.

규칙 (자세한 내용은 [AGENTS.md](../AGENTS.md)):

- 항목 추가는 대화 맥락을 가진 메인 세션만 한다. 서브에이전트와 doc-keeper는 추가하지 않고, doc-keeper는 중복 정리와 분류만 한다.
- 형식: `- [YYYY-MM-DD] [user|feedback|project|reference] 내용 (Why: ..., How to apply: ...)`
- 비밀값과 개인 식별 정보는 쓰지 않는다. 결정과 근거는 ADR, 상태와 할 일은 PROGRESS에 적고 여기에는 중복해서 쓰지 않는다.

## 항목

- [2026-12-27] [project] 비공개 개인 프로젝트이며 라이선스는 미지정이다 (Why: 개인 컨텍스트와 OAuth 연동이 포함된 개인 도구로 운영하기 때문, How to apply: README 톤은 개인 운영 및 사용 중심으로 유지하고 공개 오픈소스 전제 문구를 넣지 않는다)


