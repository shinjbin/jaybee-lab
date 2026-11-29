# 토스증권 API 연결

공식 REST 명세 v1.2.17 확인 기준으로 한국투자증권 연결을 교체했다.

- 명세: https://openapi.tossinvest.com/openapi-docs/latest/openapi.json
- 인증·호출 제한 안내: https://openapi.tossinvest.com/openapi-docs/overview.md

## 설정

`TOSS_CLIENT_ID`, `TOSS_CLIENT_SECRET`을 환경변수 또는 Kubernetes의 `jaybee-data-secret`에 설정한다. 기본 주소는 `https://openapi.tossinvest.com`이다. 기존 `KIS_*` 설정은 사용하지 않는다. 로컬에서는 저장소 루트의 `.env`에 설정하고 `backend`에서 `npm start`, `npm run dev`, `npm run worker`로 실행한다. 이 명령은 `../.env`가 있으면 읽으며, 이미 주입된 환경변수가 우선한다. `.env.example`은 예시이며 실제 인증 정보는 Git에 커밋하지 않는다. Kubernetes에서는 기존처럼 Secret으로 주입한다.

API 서버와 worker는 같은 PostgreSQL을 사용해야 한다. 시작 시 생성하는 `brokerage_api_tokens` 테이블에 액세스 토큰과 만료 시각을 저장하고, 트랜잭션 advisory lock으로 토큰 발급을 직렬화한다. 같은 client의 토큰 재발급이 이전 토큰을 무효화하므로 프로세스별 독립 발급을 피한다. 토큰 조회 키는 base URL·client ID·secret의 SHA-256이며, 테이블의 액세스 토큰은 자격 증명으로 취급한다. 다른 DB를 사용하는 배포와 같은 client를 공유하지 않는다.

## 호출 대응

| 기존 기능 | 토스증권 요청 |
| --- | --- |
| OAuth 발급 | `POST /oauth2/token`, form-urlencoded |
| 종목 현재가 | `GET /api/v1/prices?symbols=005930` |
| 장중 추정·일별 투자자 수급 | `GET /api/v1/stocks/{symbol}/investor-trading` |
| 과거 수급 금액 계산용 종가 | `GET /api/v1/candles`, `interval=1d`, `adjusted=false` |
| KOSPI 현재가 | `GET /api/v1/market-indicators/prices?symbols=KOSPI` |
| KOSPI 일봉 | `GET /api/v1/market-indicators/KOSPI/candles` |

사용하지 않던 한국투자증권 랭킹 호출은 제거했다. 수집 대상 시총 상위 종목군은 기존 KRX 서비스를 유지한다. 외부 `/api/market-indices`, `/api/investor-flows/kospi` 응답 구조도 유지한다.

## 수급 데이터 차이

- 토스 종목 수급은 **KRX·NXT 통합 수량**, 외국인은 **등록외국인** 기준이다. 종목별 거래대금은 제공하지 않는다.
- 금액은 기존처럼 수량 × 가격 추정치이며 `amountSource=quantity_x_price`로 구분한다. 당일은 현재가, 과거는 같은 거래일의 비수정 종가를 사용한다. 가격이 없으면 금액은 null이다.
- 응답의 `date`로 저장하므로 휴장일 요청에 이전 거래일 기록이 반환되어도 휴장일 실적으로 저장하지 않는다.
- 최근 두 기록을 재수집해 잠정치를 갱신한다. 당일 저녁 확정치 반영을 고려해 기본 수집 창을 KST 08:00~20:59로 설정했다. 기본 120분 주기이므로 정확한 확정 시각을 보장하지는 않으며 다음 주기에도 다시 조회한다.
- 기존 KIS 스냅샷은 삭제하지 않는다. 전환 전후 기간 집계에는 공급자·시장 범위가 다른 값이 섞일 수 있다. 새 원시 응답에는 `collection_source=toss-investor-trading`, `market_scope=KRX+NXT`를 저장한다.
- 요청은 프로세스별 기본 500ms 간격이다 (`TOSS_REQUEST_INTERVAL_MS`). HTTP 401은 공유 토큰 확인·갱신 후 한 번 재시도한다. 429는 오류로 보고하고 다음 수집 주기에서 재시도한다. 복제 수를 늘리면 client 단위 호출 제한도 함께 검토한다.

## 검증

`npm test` 또는 `npm run test:toss`로 네트워크·실제 자격 증명 없이 검증한다. 토큰 저장소의 DB 호출은 모의 구현으로 검증하며 실제 PostgreSQL 동시성 및 토스 계정 연동은 별도 통합 검증이 필요하다.

운영 Secret 적용 및 배포는 이 변경에 포함하지 않는다. 관리자 수급 수집 API는 동기 실행이므로 전체 종목 수집이 프록시의 30초 제한보다 길어질 수 있다. 정기 수집은 worker를 통해 실행한다.

## 시장 전체 누적 순매수 (코스피·코스닥)

공식 명세 v1.2.31의 `GET /api/v1/market-indicators/{KOSPI|KOSDAQ}/investor-trading`
(`interval=1d`, `count=100`, `nextUntil` 페이지네이션)를 사용한다. 개인·외국인·기관·기타법인
매수/매도 원화 금액과 기관 세부 분류를 날짜별 원본 JSON으로 `market_investor_flow_daily`에 저장한다.
외국인은 등록·미등록 합계, 시장 범위는 KRX다. 연기금 등은 기관 합계에 포함된다.
종목 순위의 수량×가격 추정치와 별도 데이터이며 실제 보유량은 아니다.

- `/api/investor-flows/markets`: DB SELECT만 실행한다. 토스 API 폴백·요청 중 갱신은 없다.
  기본 최근 1년, `startDate`/`endDate` 지정 가능 (최대 10년). 수집 전에는 빈 시계열을 반환한다.
- worker: 시장 지수·뉴스 수집과 별도의 스케줄러로 실행한다. 30초마다 실행 여부만 확인하며,
  토스 `GET /api/v1/market-calendar/KR?date=YYYY-MM-DD`의 정규장 시작/종료 시각을 따른다.
  캘린더는 한국 날짜별로 캐시하고 30분마다 갱신한다. 휴장·지연 개장/마감은 캘린더로 판단하며,
  캘린더가 실패하면 평일 여부나 고정 시간으로 추정 수집하지 않고 10분 후 재시도한다.
- 정규장 중에는 개장부터 **10분 단위**로 코스피·코스닥을 수집한다. 정상 정규장 기준
  09:00, 09:10, …, 15:20이며, 최초 최근 3년 및 이후 최신 거래일 전 7일의 수정치를 반영한다.
- 마감 후 **10분, 160분, 280분** 시점에 다시 수집한다 (정상 15:30 마감 시
  **15:40, 18:10, 20:10 KST**). 지연 마감일에는 실제 종료 시각에 맞춰 뒤로 이동한다.
  다음 거래일 **08:30 KST** 이후 전 거래일을 다시 조회해 야간/익일 수정치를 반영한다.
- 두 시장 모두 대상 거래일의 행이 저장되어야 해당 재조회가 완료된다. 마감 후 작업은
  원본 `updatedAt`이 정규장 종료 이후여야 완료로 판단한다. API에는 최종 확정 상태 필드가 없으므로,
  이 판단은 **마감 후 재조회 완료**를 뜻하며 공급자의 최종 확정 자체를 보증하지 않는다.
  전 거래일 재조회는 `endDate`를 명시하므로 주말·연휴에도 정확한 거래일로 저장한다.
- 실패/대상일 미수신/한 시장 누락/마감 전 잠정치 응답이면 10분 단위로 재시도한다.
  저장된 `collected_at`, `source_updated_at`을 확인하므로 worker가 재시작되어도 완료한 작업은
  반복하지 않고, 놓친 마감 후 작업은 다음 실행 시 보충한다. 스케줄러 중복 실행은 차단한다.
  별도 스케줄 테이블이나 DB 마이그레이션은 필요 없다.
- `TOSS_MARKET_FLOW_HISTORY_DAYS=1096`: 최초 수집할 달력 일수. 최대 3653일.
- 수동 초기 적재/재적재: `cd backend && npm run collect:market-flows -- --backfill`.
  운영과 같은 Supabase DB 연결 및 공유 토큰 테이블을 사용해야 한다. DB 비밀번호와 토스 키는 출력하지 않는다.
- 스키마는 `marketInvestorFlowSchema.js` 및 기존 `migrate.js`에 포함된다. RLS를 켜고
  `anon`·`authenticated` 접근을 차단하며, 전용 서버 역할에만 정책을 부여한다.
- 응답 원본의 `updatedAt`이 저장본보다 오래된 경우 갱신하지 않는다. 매매대금 차이는 BigInt로
  계산해 정수 문자열로 반환한다. 화면은 선택 기간의 일별 순매수를 누적해 그린다.
