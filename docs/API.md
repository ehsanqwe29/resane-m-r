# مرجع API — سایت رسانه تراز (Resane123)

همه‌ی پاسخ‌ها JSON هستند، `Cache-Control: no-store` دارند و سرصفحه‌های امنیتی
(CSP، HSTS، `nosniff`، `frame-ancestors 'none'`) را همراه می‌برند.
هیچ‌کدام از این مسیرها اعتبارنامه را در پاسخ برنمی‌گردانند.

| مورد | مقدار |
|---|---|
| پیشوند | `/api` |
| قالب | `application/json` (به‌جز فایل‌های ایستا) |
| حد بدنه | 16 KiB (`MAX_BODY_BYTES`) |
| نمونه‌ی خطا | `{"ok":false,"error":"پیام فارسی"}` |

---

## عمومی

### `POST /api/requests`

ثبت درخواست از فرم‌های عمومی سایت.

```json
{
  "kind": "mim-request",
  "orgType": "school",
  "orgName": "دبیرستان شهید بهشتی",
  "city": "تهران",
  "participants": "60",
  "fullName": "محمد احمدی",
  "role": "معاون",
  "mobile": "۰۹۱۲۳۴۵۶۷۸۹",
  "eventDate": "2030-05-01",
  "startTime": "10:00",
  "format": "in_person",
  "venue": "خیابان آزادی پلاک ۱۲",
  "consent": true,
  "page": "/mim-request.html"
}
```

| `kind` | فیلدهای الزامی |
|---|---|
| `mim-request` | `orgType, orgName, city, participants, fullName, role, mobile, eventDate, startTime, format` (+ `venue` برای حضوری) |
| `workshop-signup` | `workshop, fullName, mobile` |
| `faeraneh-join` | `fullName, mobile` |
| `newsletter` | `mobile` |
| `library-order` | `item, fullName, mobile` |

قواعد سمت سرور: `consent: true` الزامی، فقط فیلدهای هم‌نام whitelist پذیرفته می‌شوند،
ارقام فارسی/عربی به ASCII تبدیل می‌شوند، شماره همراه با `^09\d{9}$` بررسی می‌شود،
`participants` بین ۱ و ۵۰۰، تاریخ/ساعت قالب‌دار. برای `mim-request` برآورد هزینه **در سرور**
محاسبه و ذخیره می‌شود (`shared/tariffs.mjs`).

پاسخ موفق — فقط پس از `appendFile` + `datasync` روی دیسک:

```
201 {"ok":true,"reference":"RS-1K2M3-7QF2AB"}
```

| کد | معنا |
|---|---|
| 400 | داده نامعتبر (`fields` شامل خطاهای هر فیلد) |
| 403 | منبع (Origin) مجاز نیست |
| 413 | بدنه بزرگ‌تر از حد |
| 415 | Content-Type غیر JSON |
| 429 | محدودیت نرخ؛ هدر `Retry-After` |
| 503 | ذخیره‌سازی در دسترس نیست (درخواست **ذخیره نشده**) |

محدودیت نرخ: ۸ درخواست در ۱۰ دقیقه برای هر IP (کلید: `clientIp`).

### `GET /api/health`

```
200 {"ok":true,"status":"healthy","uptimeSeconds":1234}
```

هیچ نام فایل یا مسیری افشا نمی‌شود. برای healthcheck داکر و پایش بیرونی.

### `GET /api/requests?limit=50` (فقط اتوماسیون، فقط خواندن)

نیازمند `Authorization: Bearer <ADMIN_TOKEN>`؛ بدون توکن `503` (اگر تنظیم نشده) یا `401`.
هرگز به مرورگر داده نمی‌شود و امکان تغییر داده ندارد.

```
200 {"ok":true,"count":3,"corrupt":0,"items":[{…,"status":"new"}]}
```

---

## صندوق درخواست‌ها (دبیرخانه)

### `POST /api/admin/session`

```json
{"password":"…"}
```

| پاسخ | معنا |
|---|---|
| `200 {"ok":true,"csrf":"…","actor":"دبیرخانه","expiresAt":"…","statuses":{…}}` | کوکی نشست تنظیم می‌شود |
| `401` | گذرواژه نادرست |
| `404` | کنسول روی این سرور پیکربندی نشده است |
| `429` | بیش از ۵ تلاش در ۱۵ دقیقه |

کوکی: `resane_admin=<sid>.<hmac>; Path=/; HttpOnly; SameSite=Strict; Secure`.

در `APP_ENV=staging|production` سرور با پیکربندی ناایمن **بالا نمی‌آید** (`exit 1`):
`SITE_URL` باید `https` باشد، کوکی باید `Secure` باشد و `SESSION_SECRET` باید حداقل ۳۲ نویسه داشته باشد.
در `development|test` همین موارد فقط هشدار می‌دهند تا اجرای محلی روی http ممکن باشد.
امضای HMAC-SHA256 با `SESSION_SECRET` یا کلیدی که از هش گذرواژه مشتق می‌شود — با تغییر گذرواژه،
همه‌ی نشست‌ها باطل می‌شوند. عمر نشست ۸ ساعت (قابل تنظیم) و بی‌کاری بیش از ۱ ساعت = باطل.

### `GET /api/admin/session`

```
200 {"ok":true,"mode":"session","csrf":"…","readOnly":false,"statuses":{…},"stats":{"byStatus":{…}}}
```

با توکن Bearer: `mode:"token"`, `readOnly:true`, `csrf:null`.

### `DELETE /api/admin/session`

نیازمند هدر `x-csrf-token`؛ نشست را در سرور باطل و کوکی را پاک می‌کند.

### `GET /api/admin/requests`

پارامترها: `status` (`new|reviewing|follow_up|approved|rejected|completed`)، `kind`،
`q` (کد پیگیری، نام، سازمان، شهر، شماره همراه — ارقام فارسی هم پذیرفته می‌شود)،
`from`/`to` (`YYYY-MM-DD`)، `page`، `pageSize` (حداکثر ۱۰۰).

```
200 {"ok":true,"items":[…],"total":12,"page":1,"pageSize":20,"pages":1,
     "counts":{"all":12,"new":9,…},"corrupt":{"requests":0,"events":0},"statuses":{…}}
```

### `GET /api/admin/requests/:reference`

```
200 {"ok":true,"record":{…,"status":"reviewing","statusLabel":"در حال بررسی"},"history":[…],"statuses":{…}}
404 {"ok":false,"error":"درخواستی با این کد یافت نشد."}
```

### `PATCH /api/admin/requests/:reference`

فقط با نشست (توکن Bearer پاسخ `403` می‌گیرد). هدرهای لازم: `x-csrf-token` و Origin هم‌مبدأ.

```json
{"status":"reviewing","note":"تماس گرفته شد","expectedStatus":"new","reopen":false}
```

* `expectedStatus` (اختیاری ولی توصیه‌شده): وضعیتی که تصمیم بر پایه‌ی آن گرفته شده است.
  اگر در این فاصله تغییر کرده باشد → `409 STALE` و هیچ تغییری اعمال نمی‌شود.
* `reopen: true`: بازگشایی رسمی درخواست بسته‌شده؛ فقط به `reviewing` و با توضیح اجباری.
* `note`: هر توضیحی که ثبت شود باید پس از `trim` حداقل ۳ نویسه باشد (`MIN_NOTE_LENGTH`) — قاعده سمت سرور.
* گذارهای مجاز و قواعد کامل: [`docs/STATUS-WORKFLOW.md`](STATUS-WORKFLOW.md).

| کد | هدر `X-Transition-Error` | معنا |
|---|---|---|
| 200 | — | ثبت شد؛ `record` (با `allowedTransitions` و `terminal`) و `history` برگردانده می‌شود |
| 200 + `auditPending: true` | — | وضعیت قطعاً ثبت شده ولی خط گزارش رویدادها هنوز نوشته نشده؛ در ادغام مجدد کامل می‌شود |
| 403 | — | توکن CSRF نامعتبر یا تلاش با توکن اتوماسیون |
| 404 | `NOT_FOUND` | کد پیگیری ناشناخته |
| 409 | `UNCHANGED` | همین وضعیت فعلی است |
| 409 | `STALE` | وضعیت توسط کاربر دیگری تغییر کرده؛ داده‌ی تازه بارگذاری شد |
| 409 | `TERMINAL` | درخواست بسته است؛ بازگشایی رسمی لازم است |
| 422 | `INVALID_STATUS` | وضعیت ناشناخته |
| 422 | `INVALID_TRANSITION` | گذار در سیاست مجاز نیست |
| 422 | `INVALID_REOPEN_TARGET` | بازگشایی به مقصدی جز «در حال بررسی» |
| 422 | `NOTE_REQUIRED` | توضیح لازم است (رد شده، نیازمند پیگیری، بازگشایی) |
| 422 | `NOTE_TOO_SHORT` | توضیح پس از حذف فاصله‌ها کمتر از ۳ نویسه است |
| 503 | `STORE_WRITE_FAILED` | نوشتن روی دیسک شکست خورد؛ **هیچ تغییری ثبت نشد** |

برچسب‌های فارسی: `new` جدید · `reviewing` در حال بررسی · `follow_up` نیازمند پیگیری ·
`approved` تأیید شده · `rejected` رد شده · `completed` تکمیل شده.

### `GET /api/admin/audit?page=1&pageSize=50`

فقط با نشست. رخدادها: `login`, `login_failed`, `logout`, `status_changed` با `actor`، `ip`، زمان
و جزئیات. شماره‌ی همراه در گزارش رویدادها ذخیره نمی‌شود.

---

## ذخیره‌سازی

| فایل (در `DATA_DIR`) | محتوا | مجوز |
|---|---|---|
| `requests.ndjson` | هر ثبت، یک خط (فقط افزودن) | `600` |
| `status-events.ndjson` | هر تغییر وضعیت/بازگشایی، یک رخداد | `600` |
| `status-journal.ndjson` | intent/done/aborted هر تغییر وضعیت (برای بازیابی) | `600` |
| `audit.ndjson` | ورود/خروج و تغییر وضعیت‌ها | `600` |

پوشه `0750` است، هرگز از HTTP سرو نمی‌شود و در داکر روی volume `/data` قرار می‌گیرد.
نوشتن‌ها در صف تک‌نویسنده سریال می‌شوند و پیش از پاسخ ۲۰۱ `datasync` می‌شوند؛ خط خراب
هنگام خواندن نادیده گرفته و شمرده می‌شود. یک نویسنده در هر `DATA_DIR` (بدون cluster) فرض شده است.
