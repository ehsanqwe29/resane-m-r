# بازبینی سامانه‌ی جشنواره (Resane12)

مخزن: `e3030136-sys/Resane12` · شاخه بررسی‌شده: `main` (کامیت `e43f15f`) · تاریخ: ۲۷ دسامبر ۲۰۲۵

> **محدودیت مهم:** این نشست به شاخه‌ی `arena/74d6bebd-resane123` از مخزن `Resane123` قفل است.
> بنابراین Resane12 فقط «خوانده و آزمون» شد و **هیچ تغییری در آن push نشد**. اصلاحات پیشنهادی
> به‌صورت پچ آماده و در `integrations/resane12/` قرار دارد.

## ۱. معماری مشاهده‌شده

Next.js 16 (App Router) · React 19 · PostgreSQL + Drizzle ORM · Tailwind 4 · Zod · Vitest/Playwright.
۱۳۸ فایل منبع، ۲۵ صفحه، ۳۰ مسیر API، مهاجرت `drizzle/0000_init.sql`، Dockerfile و Compose،
اسکریپت‌های بکاپ/بازیابی، پیکربندی Kubernetes در `deploy/kloude`.

| حوزه | پیاده‌سازی |
|---|---|
| احراز هویت | رمز با scrypt/سالت + نشست اپک با هش SHA-256 در دیتابیس، کوکی `httpOnly`/`sameSite`/`secure`، OTP پیامکی اختیاری |
| مجوزدهی | RBAC با مجوزهای سرور (`src/lib/rbac.ts`) و بررسی در هر مسیر API، بازخوانی نقش‌ها در هر درخواست |
| CSRF | هدر `x-csrf` + بررسی `Origin`/`Sec-Fetch-Site` |
| محدودیت نرخ | جدول `rate_limits` در دیتابیس |
| بارگذاری | presigned chunks، سهمیه‌ی کاربر، بررسی نوع فایل، ذخیره خارج از وب‌روت |
| داوری کور | `jury.ts` هویت شرکت‌کننده را در پاسخ انتخاب نمی‌کند (`author: blindJudging ? null : row.author`) |
| گزارش رخداد | `audit_logs` با تریگر ضد تغییر (append-only در سطح پایگاه‌داده) |
| سرصفحه‌های امنیتی | CSP بدون `unsafe-eval` در تولید، `frame-ancestors`، HSTS، `nosniff`، Referrer/Permissions |

نتیجه: پایه‌ی امنیتی و منطق کاری حرفه‌ای است؛ مشکلات اصلی در «هم‌راستایی هویت بصری با سایت اصلی»
و چند مورد بهداشتی/عملیاتی بود، نه در منطق اصلی.

## ۲. آزمون‌های اجراشده (واقعی)

```bash
npm ci
npm run typecheck        # ✅ بدون خطا
npm run lint             # ✅ بدون خطا
DATABASE_URL=… npm run build   # ✅ ۲۲ مسیر ساخته شد
npx vitest run tests/unit      # ✅ ۱۴/۱۴ (۲ فایل)
```

اجرا نشده: `tests/integration` و `tests/e2e` (نیازمند PostgreSQL و دانلود مرورگر Playwright که در
این محیط مسدود است).

## ۳. یافته‌ها

| # | یافته | شدت | وضعیت |
|---|---|---|---|
| F1 | هویت بصری متفاوت با سایت اصلی (نیلی/زعفرانی/فیروزه‌ای در برابر سبز/رز/کاغذی) | متوسط (الزام هم‌راستایی) | **پچ آماده و آزمون‌شده**: `integrations/resane12/0001-…patch` |
| F2 | نبود لینک بازگشت به سایت اصلی | کم | در همان پچ با `MAIN_SITE_URL` افزوده شد |
| F3 | نبود `X-Frame-Options` (فقط `frame-ancestors`) | کم | در پچ افزوده شد |
| F4 | نام پروژه `nextjs-postgresql-template` | کم | در پچ اصلاح شد |
| F5 | فایل `backend-architecture-and-security.zip` در مخزن | کم (بهداشت مخزن) | باقی‌مانده — حذف نیازمند تأیید شما |
| F6 | دو وابستگی فونت (`vazirmatn` و `@fontsource-variable/vazirmatn`) | کم | باقی‌مانده |
| F7 | مجوز GPL-3.0 برای `iran-locations.json` | متوسط (حقوقی) | باقی‌مانده (خود تیم هم در README هشدار داده) |
| F8 | CSP شامل `'unsafe-inline'` برای اسکریپت | کم | لازمه‌ی Next؛ توصیه: nonce در نسخه‌های بعد |
| F9 | HSTS بدون `includeSubDomains`/`preload` | کم | باقی‌مانده |
| F10 | نبود CORS/JSON عمومی برای جشنواره‌ها تا سایت اصلی بتواند زنده بخواند | متوسط (یکپارچگی) | باقی‌مانده؛ فعلاً داده‌ی جشنواره‌ها در `src/data/festivals.json` سایت اصلی نگه‌داری می‌شود |

## ۴. پیشنهاد گام بعدی برای Resane12

1. اعمال پچ هویت بصری در شاخه‌ی جدا + PR (دستورها در `integrations/resane12/README.md`).
2. افزودن `GET /api/public/festivals` (فقط فیلدهای عمومی: عنوان، خلاصه، وضعیت، بازه‌ی ارسال، بخش‌ها)
   با CORS محدود به دامنه‌ی سایت اصلی و کش کوتاه، تا کارت‌های سایت اصلی از داده‌ی واقعی سامانه پر شود.
3. اجرای تست‌های یکپارچگی/E2E روی استیجینگ با PostgreSQL جدا.
4. بازبینی مجوز داده‌ی استان‌ها.
5. افزودن ناوبری پایین موبایل (اختیاری) برای هم‌سانی تجربه با سایت اصلی.

## ۵. مسیرهای مهم برای اتصال از سایت اصلی

`/` · `/festivals` · `/festivals/[slug]` · `/login` · `/register` · `/forgot` · `/dashboard` ·
`/jury` · `/admin` · `/news` · `/announcements` · `/api/health`
