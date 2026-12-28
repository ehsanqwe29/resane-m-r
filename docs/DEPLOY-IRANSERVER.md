# استقرار روی سرور ایران‌سرور — برنامه‌ی استیجینگ

> **وضعیت:** این سند «برنامه و دستورالعمل» است. هیچ سروری خریداری نشده، هیچ پرداختی انجام نشده و
> هیچ استقرار واقعی اجرا نشده است. تمام مراحل زیر باید توسط شما روی سرور اجرا و تأیید شود.

---

## ۱. جمع‌بندی نیازمندی‌ها (ارزیابی واقعی پروژه)

سایت Resane123 در حالت Docker یک فرایند Node دارد که فایل‌های ایستا را سرو می‌کند و درخواست‌ها را
در یک فایل NDJSON می‌نویسد. مصرف واقعی: ۳۰–۸۰ MB حافظه و نوسان پردازنده تقریباً صفر.
بنابراین **خودِ سایت به سرور بزرگی نیاز ندارد**؛ ظرفیت اصلی را پلتفرم جشنواره (Resane12 + PostgreSQL)
می‌طلبد.

| مؤلفه | پیشنهاد استیجینگ | دلیل |
|---|---|---|
| CPU / RAM | ۲ vCPU / ۴ GB (شروع) | Next.js (Resane12) + PostgreSQL + پروکسی روی یک ماشین |
| اگر فایل‌های داوری سنگین است | ۴ vCPU / ۸ GB + NVMe | بارگذاری فایل تا `MAX_UPLOAD_MB` |
| دیسک | NVMe، حداقل ۵۰ GB | تصاویر/ویدیو ارسالی + بکاپ محلی |
| سیستم‌عامل | Ubuntu Server 22.04/24.04 LTS | پشتیبانی طولانی، بسته‌های به‌روز |
| معماری اجرا | Docker + Docker Compose | بازتولیدپذیری، به‌روزرسانی ساده |
| پروکسی/TLS | Caddy (خودکار) یا nginx + certbot | HTTPS اجباری |
| پورت باز عمومی | 22, 80, 443 فقط | PostgreSQL هرگز عمومی نمی‌شود |
| دامنه‌ها | `example.ir` و `festival.example.ir` | دو رکورد A به IP سرور |

جداسازی محیط‌ها:

| محیط | دامنه | پایگاه‌داده | داده |
|---|---|---|---|
| استیجینگ | `stage.example.ir` / `stage-festival.example.ir` | `festival_staging` (PostgreSQL جدا) | داده‌ی نمونه، بدون داده‌ی واقعی کاربران |
| عملیاتی | `example.ir` / `festival.example.ir` | `festival_production` | فقط پس از تأیید شما |

> **قاعده‌ی سخت:** در استیجینگ از هیچ اعتبارنامه یا داده‌ی عملیاتی استفاده نشود. `APP_ENV=staging`،
> `SITE_URL` و `FESTIVAL_BASE_URL` دامنه‌ی استیجینگ، و `DATABASE_URL` پایگاه‌داده‌ی جدا.

## ۲. پیش‌نیازهای سرور (یک‌بار)

```bash
# کاربر غیرروت
adduser deploy && usermod -aG sudo deploy
# به‌روزرسانی و ابزارهای پایه
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl ca-certificates ufw fail2ban unattended-upgrades git
# فایروال
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow 22/tcp && sudo ufw allow 80,443/tcp && sudo ufw enable
# به‌روزرسانی امنیتی خودکار
sudo dpkg-reconfigure -plow unattended-upgrades
# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker deploy
```

فایل `/etc/ssh/sshd_config` (سخت‌سازی): `PermitRootLogin no`، `PasswordAuthentication no`،
`MaxAuthTries 3`، سپس `sudo systemctl restart ssh`. کلید عمومی خود را قبل از این تغییر
در `~/.ssh/authorized_keys` قرار دهید.

## ۳. استقرار Resane123 (سایت اصلی)

```bash
sudo mkdir -p /opt/resane123 && sudo chown deploy:deploy /opt/resane123
git clone --branch main https://github.com/e3030136-sys/Resane123.git /opt/resane123
cd /opt/resane123
cp .env.example .env && chmod 600 .env
```

گذرواژهٔ کنسول دبیرخانه را بسازید (هش، نه گذرواژهٔ خام):

```bash
npm run admin:hash -- "یک گذرواژهٔ بلند و یکتا"
# خروجی: ADMIN_PASSWORD_HASH=scrypt$…  و  SESSION_SECRET=…
```

`.env` نمونه‌ی استیجینگ:

```env
# staging/production در این حالت‌ها سخت‌گیرانه بررسی می‌شود (ادامه را ببینید)
APP_ENV=staging
SITE_URL=https://stage.example.ir
FESTIVAL_BASE_URL=https://stage-festival.example.ir
PORT=8080
HOST=0.0.0.0
DATA_DIR=/data
# کنسول درخواست‌ها (الزامی برای پیگیری فرم‌ها)
ADMIN_PASSWORD_HASH=<خروجی npm run admin:hash>
ADMIN_NAME=دبیرخانه
SESSION_SECRET=<خروجی openssl rand -hex 32 — حداقل ۳۲ نویسه و اجباری>
SESSION_TTL_MINUTES=480
SESSION_IDLE_MINUTES=60
# توکن اتوماسیون، فقط خواندنی (اختیاری)
ADMIN_TOKEN=<خروجی openssl rand -hex 32>
TRUST_PROXY_HOPS=1
DOMAIN=stage.example.ir
ACME_EMAIL=admin@example.ir
```

> **قواعد سخت‌گیرانه‌ی استیجینگ/عملیاتی (سرور در صورت تخلف بالا نمی‌آید):**
> ۱) `SITE_URL` باید `https` باشد؛ ۲) کوکی‌ها `Secure` باشند (از `SITE_URL` استنتاج یا با `COOKIE_SECURE=true`)؛
> ۳) `SESSION_SECRET` حداقل ۳۲ نویسه. برای اجرای محلی روی http از `APP_ENV=development` استفاده کنید.
>
> کوکی نشست همیشه `HttpOnly; SameSite=Strict; Path=/` و بدون `Domain` است. پشت Caddy/nginx مقدار
> `TRUST_PROXY_HOPS=1` بگذارید (Caddy هدر `X-Forwarded-For` را بازنویسی می‌کند و nginx با
> `$proxy_add_x_forwarded_for` آن را می‌افزاید؛ سرور فقط آخرین ورودی مورد اعتماد را برمی‌دارد).
> با `TRUST_PROXY_HOPS=0` هدر فوروارد کامل نادیده گرفته می‌شود (IP به‌جای کاربر، IP پروکسی ثبت می‌شود).
>
> `SITE_URL` و `FESTIVAL_BASE_URL` هم به‌عنوان **آرگومان بیلد** به ایمیج داده می‌شوند
> (`docker compose build` آن‌ها را از همین `.env` می‌خواند) و هم در زمان اجرا اعمال می‌شوند.

```bash
docker compose up -d --build
docker compose logs -f app            # باید server_started و config نوشته‌شده را ببینید
curl -fsS https://stage.example.ir/api/health
```

بررسی سریع پس از بالا آمدن:

```bash
curl -fsS https://stage.example.ir/api/health          # {"ok":true,…}
curl -s -o /dev/null -w "%{http_code}\n" https://stage.example.ir/server/index.mjs   # باید 404 باشد
# ورود به کنسول (کوکی نشست را نگه می‌دارد):
curl -s -c /tmp/jar -X POST https://stage.example.ir/api/admin/session \
  -H 'Content-Type: application/json' -d '{"password":"…"}' | head -c 200
curl -s -b /tmp/jar "https://stage.example.ir/api/admin/requests?pageSize=5" | head -c 300
```

نکته‌ها:

* تنها سرویس `proxy` پورت عمومی دارد؛ `app` روی شبکه‌ی داخلی و پورت ۸۰۸۰ است.
* کانتینر `app` با `read_only: true` و `cap_drop: ALL` و کاربر `node` اجرا می‌شود؛ تنها
  volume `/data` قابل نوشتن است. چون ریشهٔ سایت فقط‌خواندنی است، `assets/js/runtime-config.js`
  از محیط زنده سرو می‌شود (`no-store`) و بازنویسی فایل‌های HTML در کانتینر انجام نمی‌شود؛
  به همین دلیل باید `SITE_URL`/`FESTIVAL_BASE_URL` را به‌عنوان آرگومان بیلد هم بدهید تا
  لینک‌های بدون جاوااسکریپت هم درست باشند.
* تصویر داکر چندمرحله‌ای است: مرحلهٔ بیلد `src/`, `tools/`, `shared/` را می‌بیند، مرحلهٔ نهایی فقط
  سایت ساخته‌شده + `server/` + `shared/` را دارد (بدون تست، داکیومنت و `node_modules`).
* اگر کنسول را نمی‌خواهید، `ADMIN_PASSWORD_HASH` را خالی بگذارید؛ صفحهٔ `/admin.html` پیام
  «فعال نشده» و لینک سامانهٔ جشنواره را نشان می‌دهد و API آن ۴۰۴ می‌دهد.
* اگر DNS هنوز آماده نیست، در `deploy/Caddyfile` آدرس را موقتاً `:80` بگذارید (بدون TLS).
* برای میزبانی فقط-ایستا (Liara) می‌توانید بدون API هم منتشر کنید؛ در آن حالت فرم‌ها پیام صریح
  «ثبت برخط فعال نیست» و مسیر واتساپ/تلفن را نشان می‌دهند.

## ۴. استقرار Resane12 (سامانه جشنواره)

```bash
sudo mkdir -p /opt/resane12 && sudo chown deploy:deploy /opt/resane12
git clone https://github.com/e3030136-sys/Resane12.git /opt/resane12
cd /opt/resane12
cp .env.example .env && chmod 600 .env
# حداقل‌های الزامی: DATABASE_URL، APP_SECRET (۳۲+ نویسه)، APP_URL، ADMIN_MOBILE، ADMIN_PASSWORD
# اختیاری: MAIN_SITE_URL=https://stage.example.ir (برای دکمه «سایت اصلی» — نیازمند پچ integrations/resane12)
docker compose up -d --build
```

مهاجرت پایگاه‌داده **پیش از** بالا آمدن نسخه‌ی جدید:

```bash
docker compose run --rm app sh -c "npm run db:migrate"   # یا: node scripts/migrate.mjs
```

> پیش از هر مهاجرت، بکاپ پایگاه‌داده: `docker compose exec db pg_dump -U festival festival | gzip > db-$(date +%F-%H%M).sql.gz`
> و در صورت شکست: بازگردانی همان فایل. همچنین بکاپ پوشه‌ی `storage` (فایل‌های ارسالی).

## ۵. بکاپ، بازیابی، پایش

بکاپ (روزانه، ساعت ۳ بامداد):

```bash
sudo mkdir -p /var/lib/resane123 /var/backups/resane123
sudo chown deploy:deploy /var/lib/resane123 /var/backups/resane123
# در cron کاربر deploy:
crontab -e
15 3 * * * DATA_DIR=/var/lib/resane123 /opt/resane123/deploy/backup.sh >> /var/log/resane123-backup.log 2>&1
```

اگر از Docker volume استفاده می‌کنید:

```bash
docker run --rm -v resane123_requests:/data -v /var/backups/resane123:/backup alpine \
  tar -czf /backup/requests-$(date +%F).tar.gz -C /data .
```

بازیابی: `sudo DATA_DIR=/var/lib/resane123 ./deploy/restore.sh /var/backups/resane123/…tar.gz`
(سرویس را متوقف می‌کند، نسخه‌ی قبلی را کنار می‌گذارد و سپس بازمی‌گرداند.)

پایش:

* `GET /api/health` → `{ ok: true }` هر ۶۰ ثانیه از یک سرویس پایش بیرونی (Uptime Kuma/Healthchecks).
* لاگ‌ها JSON خط‌به‌خط روی stdout؛ با `docker compose logs` یا journald. چرخش لاگ با
  `max-size: 10m, max-file: 5` تنظیم شده است.
* هشدار دیسک: `df -h` روزانه؛ برای Resane12 حجم `storage` را پایش کنید.

## ۶. مدیریت درخواست‌های دریافتی (بدون پنل در سایت اصلی)

راه اصلی: مرورگر → `https://stage.example.ir/admin.html` (جست‌وجو، فیلتر، تغییر وضعیت، تاریخچه).

برای اتوماسیون/پایش:

```bash
# فقط خواندن، با توکن
curl -sS -H "Authorization: Bearer $ADMIN_TOKEN" https://stage.example.ir/api/requests?limit=20 | jq

# مستقیم از فایل (سه فایل: ثبت‌ها، رویدادهای وضعیت، گزارش مدیریتی)
docker compose exec app sh -c 'tail -n 20 /data/requests.ndjson | jq'
docker compose exec app sh -c 'tail -n 20 /data/status-events.ndjson | jq'
```

هر رکورد شامل `reference`, `kind`, `receivedAt`, `data` (شماره‌ی همراه نرمال‌شده) و برای
درخواست‌های رویداد، `estimate` محاسبه‌شده در سرور است. شماره‌ی کارت/CVV هرگز درخواست نمی‌شود.

## ۷. چک‌لیست پیش از عملیاتی شدن

- [ ] `SITE_URL` و `FESTIVAL_BASE_URL` روی دامنه‌ی عملیاتی تنظیم و هر دو با HTTPS باز شوند.
- [ ] `ADMIN_PASSWORD_HASH` برای دبیرخانه تنظیم، گذرواژه در جای امن نگه‌داری و `SESSION_SECRET` (۳۲+ نویسه) جدا از استیجینگ.
- [ ] وجود `status-journal.ndjson` در `DATA_DIR` و پوشش آن در بکاپ تأیید شود (بکاپ کل `DATA_DIR` را آرشیو می‌کند؛ بازیابی ژورنال در راه‌اندازی سرور خودکار است).
- [ ] `APP_ENV=staging|production`, `SITE_URL=https://…` و کوکی‌های `Secure` تأیید شده باشد (سرور در غیر این صورت عمداً بالا نمی‌آید).
- [ ] بررسی گردش وضعیت: یک درخواست ساختگی را در کنسول تا «تأیید شده» و «تکمیل شده» ببرید، سپس بازگشایی رسمی را امتحان کنید (`docs/STATUS-WORKFLOW.md`).
- [ ] `ADMIN_TOKEN` (اگر استفاده می‌شود) حداقل ۳۲ نویسه و جدا از استیجینگ؛ به مرورگر داده نمی‌شود.
- [ ] `APP_SECRET`, `ADMIN_PASSWORD`, `DATABASE_URL` عملیاتی فقط در `.env` سرور (دسترسی 600).
- [ ] PostgreSQL هیچ پورت عمومی ندارد (`docker compose` پایگاه‌داده را expose نمی‌کند).
- [ ] بکاپ خودکار تست بازیابی شده است (حداقل یک بار روی استیجینگ).
- [ ] `curl -I https://…/` شامل CSP, HSTS, X-Content-Type-Options باشد.
- [ ] تست ارسال هر پنج نوع فرم روی استیجینگ و مشاهده‌ی رکورد در `requests.ndjson`.
- [ ] `MAIN_SITE_URL` در Resane12 و `FESTIVAL_BASE_URL` در Resane123 یکدیگر را تأیید کنند.
- [ ] ایمیل/پیامک اطلاع‌رسانی به دبیرخانه تنظیم شود (در نسخه‌ی فعلی، مشاهده از API/فایل).
- [ ] صفحه‌های `docs/MOBILE-QA.md` روی دستگاه‌های واقعی تأیید شوند.

## ۸. بازگشت به نسخه‌ی قبل (Rollback)

```bash
cd /opt/resane123
git log --oneline -5
git checkout <commit-قبلی> && docker compose up -d --build
# داده‌ها دست‌نخورده می‌مانند (volume /data)
```

برای Resane12 علاوه بر تصویر قبلی، پایگاه‌داده را از بکاپ قبل از مهاجرت بازگردانید.

## ۹. آنچه برای عملیاتی شدن واقعی لازم است (خارج از این مخزن)

| مورد | نیاز به |
|---|---|
| خرید VPS و دامنه | تصمیم و پرداخت شما (انجام نشده) |
| `ADMIN_PASSWORD_HASH` و تحویل گذرواژه به دبیرخانه | تصمیم شما (تولید هش با `npm run admin:hash`) |
| صدور گواهی TLS | دسترسی DNS و باز بودن پورت ۸۰/۴۴۳ |
| ارسال پیامک OTP در Resane12 | کلید سرویس پیامکی (کاوه‌نگار/اس‌ام‌اس.آی‌آر) |
| اطلاع‌رسانی درخواست‌ها به دبیرخانه | انتخاب کانال (ایمیل/پیامک/تلگرام) و اعتبارنامه |
| تأیید محتوا (آمار، تعرفه، تاریخ جشنواره‌ها) | شما |
