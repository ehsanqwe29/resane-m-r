# Resane12 — هم‌راستاسازی هویت بصری و اتصال به سایت اصلی

این پوشه یک پچ آماده و **آزمایش‌شده** برای پروژه‌ی جشنواره (`e3030136-sys/Resane12`) دارد.

> **چرا پچ و نه_push_؟** این نشست روی شاخه‌ی `arena/74d6bebd-resane123` از مخزن `Resane123` قفل است و
> اجازه‌ی نوشتن روی مخزن دوم (`Resane12`) را ندارد. بنابراین تغییرات در یک کلون محلی اعمال،
> **تایپ‌چک، لینت و بیلد** شد (همه موفق) و به‌صورت پچ برای بازبینی و اعمال شما آماده شده است.

## فایل

`0001-align-with-resane123-identity.patch` — بر پایه‌ی کامیت `e43f15f` (شاخه `main` مخزن Resane12).

## چه چیزی را تغییر می‌دهد

| فایل | تغییر | دلیل |
|---|---|---|
| `src/app/globals.css` | توکن‌های رنگ مشترک: `ink #10241d`، `teal #157458`، `saffron #c9a227`، `saffron-dark #8a6a15`، `paper #fbf9f4` | هویت بصری Resane12 (نیلی/زعفرانی/فیروزه‌ای) با سایت اصلی (سبز/طلایی/کاغذی) یکی می‌شود؛ ساختار و اجزا دست‌نخورده می‌مانند |
| `src/lib/env.ts` | افزودن `mainSiteUrl` از `MAIN_SITE_URL` (با اعتبارسنجی) | لینک بازگشت به سایت اصلی |
| `src/components/site-header.tsx` | دکمه‌ی «سایت اصلی» در نوار دسکتاپ، فقط وقتی متغیر تنظیم شده باشد | گردش کاربر بین دو پلتفرم |
| `next.config.ts` | افزودن `X-Frame-Options: DENY` | سخت‌سازی برای مرورگرهای قدیمی‌تر (در کنار `frame-ancestors`) |
| `package.json` | نام/توضیح پروژه: `resane12-festival` | حذف نام قالب اولیه |
| `.env.example` | `MAIN_SITE_URL=` | مستندسازی متغیر جدید |

## نحوه‌ی اعمال

```bash
git clone https://github.com/e3030136-sys/Resane12.git
cd Resane12
git switch -c chore/brand-alignment
git apply --3way /path/to/0001-align-with-resane123-identity.patch
npm ci
npm run typecheck && npm run lint
DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build npm run build
git add -A && git commit -m "Align design tokens with Resane123 and link back to the main site"
git push origin chore/brand-alignment   # سپس Pull Request
```

سپس در `.env` سرور جشنواره:

```env
MAIN_SITE_URL=https://<دامنه-سایت-اصلی>
```

و در `.env` سایت اصلی (Resane123):

```env
FESTIVAL_BASE_URL=https://<دامنه-سامانه-جشنواره>
```

## نتیجه‌ی آزمایش پچ (اجرا شده در کلون محلی، ۲۷ دسامبر ۲۰۲۵)

```
npm run typecheck   ✓ (بدون خطا)
npm run lint        ✓ (بدون خطا)
npm run build       ✓ (تمام مسیرها ساخته شد)
```

## موارد باقی‌مانده در Resane12 (نیازمند تصمیم شما، در پچ اعمال نشده)

1. حذف فایل `backend-architecture-and-security.zip` از مخزن (آرتیفکت قدیمی).
2. حذف وابستگی تکراری فونت (`vazirmatn` در کنار `@fontsource-variable/vazirmatn`).
3. بازبینی مجوز `src/db/data/iran-locations.json` (GPL-3.0) پیش از انتشار تجاری.
4. اجرای تست‌های یکپارچگی و E2E روی سرور استیجینگ (نیازمند PostgreSQL و مرورگر).
