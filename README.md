# 송산중고낚시 견적 관리

Next.js App Router, React, TypeScript, Tailwind CSS로 만든 직원용 낚시대·용품 견적 도구입니다. `fishjoongo-renewal`과 같은 `src/app` · `src/components` · `src/lib` 구성을 사용합니다.

기존 Firebase Auth 계정과 Cloud Firestore 데이터를 그대로 연결합니다. 브랜드·낚시대·견적 기록을 다른 데이터베이스로 옮기지 않습니다.

## 실행

Node.js 22 LTS(22.13+) 또는 24 LTS를 사용합니다.

```bash
npm ci
cp .env.example .env.local
npm run dev
```

`.env.local`에 기존 Firebase 웹 앱의 `NEXT_PUBLIC_FIREBASE_API_KEY`를 입력합니다. 나머지 Firebase 프로젝트 설정은 기존 프로젝트를 기본값으로 사용하며 `.env.example`에서 확인할 수 있습니다. 기존 `FIREBASE_WEB_API_KEY` 환경 변수나 로컬 `.vscode/dart_defines.local.json`이 있으면 개발·빌드 스크립트가 재사용합니다. 실제 설정 파일을 커밋하지 않습니다.

## 기능

- 이메일·비밀번호 로그인 및 `staff/{uid}.enabled == true` 직원 권한 확인
- 고객 한 명의 견적에 낚시대·텐트·좌대·받침틀 등 여러 품목을 함께 추가
- 등록 용품 선택 또는 직접 입력, 제품별 단위·규격·선택 구성·단가 기록
- 분류별 구성 템플릿, 제품별 단일/다중/수량 선택 구성과 증감 가격 관리
- 전체 합계 확인, 견적 한 번에 저장, 제목·고객명·메모·항목 수정
- 당시 이름·단가·적용율·금액·기록 시간을 보존하는 견적 내역
- 수정 버전(`revision`)을 확인하는 Firestore 트랜잭션으로 동시 수정 보호
- 전체 견적 텍스트·이미지 복사, 한 장의 PNG 저장, 인쇄·PDF 저장
- 공통 브랜드 관리와 제품 관리의 낚시대·용품·분류/구성 탭
- 관리자용 JSON 백업·가져오기 및 기본 데이터 불러오기
- 마우스·Tab 포커스 시 텍스트 전체 선택
- 노트북 1280×720·1366×768 중심의 상단 메뉴와 간결한 견적·가격표 목록
- 수량 입력에서 Enter로 다음 칸수 이동, Ctrl/⌘+Enter로 견적에 담기

낚시대 가격표는 칸수별 **신품가**(쇼핑몰 판매가, 참고용)와 **중고 판매가**(우리 매장 판매가)를 따로 둡니다. 두 값 모두 선택 입력이며, 매입·판매 견적의 기준 단가는 모두 중고 판매가입니다. 신품가는 낚시대 담기 화면에 참고로만 보이고 견적 금액에 들어가지 않습니다. 낚시대 매입은 적용율을 반영한 **대당 단가를 천 원 단위로 내림**, 판매는 **올림**한 뒤 수량을 곱합니다.

용품 추가·수정은 **적용율 계산**으로 열립니다. 낚시대와 같이 40~100% 중 5% 단위로 고릅니다. 새 용품의 기본값은 70%이며, 판매 견적에서 과거 판매글을 선택하면 해당 판매가를 유지하도록 100%로 시작합니다. 수정할 때는 저장한 적용율을 유지하고, 금액을 직접 입력했던 항목은 적용율을 고르기 전까지 기존 협의 단가를 유지합니다.

적용율 계산은 구성 포함 기준 단가에 적용율을 곱해 원 단위로 반올림합니다. 금액 직접 입력은 **협의 본품 단가 + 1개당 선택 구성 금액**을 그대로 사용합니다. 본품 수량은 최종 단가에 한 번 곱합니다. 기준가가 없는 품목이 포함되면 전체 기준 총액과 평균 적용율은 `—`로 표시합니다.

## 용품과 구성 확장

`/products`에서 낚시대·용품·분류/구성을 관리합니다. 텐트·좌대·받침틀 프리셋은 편집을 시작하는 예시이며, 운영 데이터로 자동 등록되지 않습니다. 분류명·단위·구성 그룹·선택지·매입/판매 증감 가격을 직접 추가하거나 수정할 수 있습니다. 분류 템플릿을 기존 제품에 가져오면 기존 구성 가격을 유지하면서 새로운 항목을 병합합니다.

용품 등록 화면에서도 새 분류를 바로 만들 수 있습니다. 분류를 저장하면 자동으로 선택되고, 작성 중이던 제품명·가격·직접 수정한 구성은 유지됩니다. 분류가 아직 없어도 용품 등록을 시작할 수 있습니다.

`equipment_categories`는 분류와 기본 구성 템플릿, `equipment_products`는 제품별 기준가와 구성을 저장합니다. 두 컬렉션은 기존과 동일하게 활성 직원만 접근합니다. 낚시대는 기존 `fishing_rods`를 유지하고 `lengths`·`usedLengthPrices`(중고 판매가)·`newLengthPrices`(신품가)를 저장합니다. 이전 문서의 `purchaseLengthPrices`(없으면 `lengthPrices`)는 중고 판매가로 읽고, 저장할 때는 이전 버전 화면을 위해 중고 판매가를 세 가지 예전 필드에 함께 기록합니다.

낚시대 관리의 **검토 낚시대 등록**은 `src/lib/data/reviewed-rods.json`의 조사 목록을 미리 보여 준 뒤 선택한 항목만 등록합니다. 없는 낚시대와 브랜드는 새로 만들고, 기존 낚시대는 비어 있거나 0원인 칸만 채웁니다. 이미 입력한 가격은 바꾸지 않고, 등록 직전에 최신 가격표로 다시 계산합니다.

**가격 정정**은 판매처 재확인으로 바뀐 신품가를 고칩니다. 저장된 신품가가 예전 검토 목록 값(`src/lib/data/reviewed-rod-price-history.json`)과 같고 현재 목록 값과 다를 때만 현재 값으로 바꾸거나, 현재 목록에 그 칸의 신품가가 없으면 비웁니다. 직접 입력한 가격·중고 판매가·칸수는 바꾸지 않으며, 낚시대마다 최신 문서를 다시 읽어 같은 규칙을 확인한 뒤 저장합니다. 검토 목록을 바꾼 뒤에는 `npm run build:reviewed-history`로 기록 파일을 다시 만듭니다.

견적은 `rod`/`equipment` 항목을 함께 저장합니다. 용품에는 제품·분류 연결과 별도로 당시 이름·규격·단위·구성 이름/수량/가격·협의 단가를 복제해 기록합니다. 제품이나 구성 설정이 바뀌어도 기존 견적을 현재 카탈로그로 다시 계산하지 않습니다. 종류 필드가 없는 과거 견적은 낚시대로 읽으므로 운영 문서의 일괄 변환이 필요하지 않습니다.

## 코드 구성

- `src/app`: Next.js 페이지와 전역 레이아웃
- `src/components`: 직원용 셸, 공통 입력·모달, 견적·카탈로그 화면과 CSS Modules
- `src/lib/domain.ts`: 데이터 호환과 계산 로직
- `src/lib/equipment.ts`: 용품·구성 검증, 템플릿 병합과 가격 계산
- `src/lib/equipment-context.tsx`: 용품·분류 실시간 구독과 독립 오류 처리
- `src/lib/repository.ts`: Firebase 실시간 구독·CRUD·견적 트랜잭션
- `src/lib/rod-import.ts`: 검토 낚시대 목록 검증과 빈칸 보완 계획
- `src/lib/rod-price-correction.ts`: 예전 검토 신품가 기록 검증과 가격 정정 계획
- `src/lib/app-context.tsx`: 로그인·직원 권한·공용 카탈로그 상태
- `src/lib/quote-draft-context.tsx`: 작성 중인 여러 낚시대 견적
- `src/lib/format.ts`: 한국 숫자·서울 시간 표시
- `public/defaults`: 기존 브랜드·낚시대 기본 데이터
- `tests`: 도메인·저장소 테스트 및 실제 브라우저 검증

## 검증

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:browser
npm run test:production
```

브라우저 검증은 개발 전용 메모리 저장소를 사용하고, 운영 Firebase 요청이 발생하지 않는지도 확인합니다. `NEXT_PUBLIC_DEMO_MODE=true npm run dev`로 같은 예시 화면을 볼 수 있습니다. 운영 빌드에서는 예시 모드를 켤 수 없으며 배포 스크립트도 이 설정을 거부합니다.

운영 빌드 검증은 `npm run build` 후 실행하며, 실제 로그인 시도 없이 정적 경로와 로그인 보호 화면을 확인합니다.

## 배포

현재 Cloudflare Pages 프로젝트와 주소를 유지합니다.

- 프로젝트: `fishjoongo-helper`
- 주소: `https://fishjoongo-helper.pages.dev`
- 운영 브랜치: `master`
- 산출물: Next.js 정적 export `out/`

```bash
./scripts/deploy_pages.sh
```

반드시 이 스크립트를 사용합니다. 로컬 Firebase 설정을 불러와 빌드한 뒤 기존 Pages 프로젝트에 배포합니다. 리뉴얼 프로젝트의 Workers·Postgres·R2는 이 도구에 필요하지 않아 가져오지 않았습니다. 견적 ID는 정적 경로에서 조회할 수 있도록 `/quotes/detail?id=...`로 표시합니다.

견적 기능을 처음 운영에 적용할 때는 보안 규칙도 반영해야 합니다.

```bash
firebase deploy --only firestore:rules --project frc-staff-juwon-20260226
```

`public/flutter_service_worker.js`와 앱의 정리 코드가 기존 Flutter 서비스 워커를 해제합니다. 새 앱은 오프라인 우선 캐시를 사용하지 않습니다.

## 이전 Flutter 코드

기존 구현과 이번 대화에서 작성한 Flutter 견적 기능은 삭제하지 않고 `legacy/flutter/`에 보관했습니다. 현재 앱은 Flutter SDK 없이 개발·빌드·배포할 수 있습니다. 이전 구현의 문서·테스트·플랫폼 프로젝트도 해당 폴더에서 확인할 수 있습니다. 운영 데이터는 변경하지 않습니다.
