# Telegram Expense Bot + AI + Google Sheets + Dashboard

ระบบตัวอย่างสำหรับ Telegram Bot 1 ตัว รองรับผู้ใช้หลายคนแบบ private chat:
- ผู้ใช้กด `/start` แล้วลงทะเบียนอัตโนมัติ
- ส่งรูปใบเสร็จ/สลิป หรือพิมพ์รายการ
- Gemini อ่านข้อมูลและสร้างรายการรอตรวจสอบ
- ผู้ใช้กดยืนยัน/ยกเลิกผ่าน Inline Keyboard
- บันทึกลง Google Sheets โดยผูก Telegram User ID
- Dashboard แสดงเฉพาะรายการของผู้ใช้ที่เปิดผ่าน Telegram Mini App

## 1. สร้าง Google Sheet

สร้างชีต 2 ชีต ชื่อ `Users` และ `Transactions` แล้วใส่หัวตารางตามนี้

**Users (A:F)**
`CreatedAt | TelegramUserId | Username | FirstName | LastName | Status`

**Transactions (A:J)**
`CreatedAt | TelegramUserId | Date | Type | Category | Description | Merchant | Amount | Note | Source`

แชร์ Google Sheet ให้ Service Account email ด้วยสิทธิ์ Editor

## 2. สร้าง Service Account

ใน Google Cloud:
1. เปิด Google Sheets API
2. สร้าง Service Account
3. สร้าง JSON Key
4. นำเนื้อหา JSON ทั้งก้อนไปเก็บเป็น Secret ชื่อ `GOOGLE_SERVICE_ACCOUNT_JSON`

อย่า commit ไฟล์ key ลง GitHub

## 3. สร้าง Gemini API Key

สร้าง API key ใน Google AI Studio แล้วเก็บเป็น Worker secret `GEMINI_API_KEY`.

## 4. ตั้งค่า Cloudflare

ติดตั้ง Wrangler และล็อกอิน:
```bash
npm install -g wrangler
wrangler login
wrangler kv namespace create PENDING
```
นำ ID ที่ได้ไปแทน `REPLACE_WITH_KV_NAMESPACE_ID` ใน `wrangler.toml`.

ตั้งค่า:
```bash
wrangler secret put TELEGRAM_BOT_TOKEN
wrangler secret put TELEGRAM_WEBHOOK_SECRET
wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
wrangler secret put GEMINI_API_KEY
```
แก้ `SHEET_ID` ใน `wrangler.toml`.

Deploy:
```bash
wrangler deploy
```

## 5. ตั้ง Telegram Webhook

เลือก secret token ยาวแบบสุ่ม (ตัวอักษร a-z A-Z 0-9 _ - เท่านั้น) ให้ตรงกับ `TELEGRAM_WEBHOOK_SECRET` แล้วเรียก:
```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -d "url=https://<YOUR-WORKER>.workers.dev/telegram/webhook" \
  -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
```

## 6. เปิด Dashboard เป็น Telegram Mini App

1. ตั้งค่า Web App URL ผ่าน BotFather (Menu Button หรือ Main Mini App) เป็น `https://<YOUR-WORKER>.workers.dev/`
2. ให้ผู้ใช้เปิด Dashboard ผ่านปุ่ม Web App ใน Telegram เท่านั้น เพราะระบบตรวจ Telegram `initData`
3. หากต้องการปุ่มเมนูถาวร ให้ตั้งค่า Menu Button ใน BotFather

## 7. ทดสอบ

- เปิดแชต Bot แล้วกด `/start`
- ส่งข้อความ `รายจ่าย ค่าอาหาร 120 บาท`
- ตรวจสอบข้อมูลที่ Bot แสดง แล้วกดยืนยัน
- ส่งรูปใบเสร็จ
- เปิด Dashboard ผ่าน Telegram Mini App

## ข้อควรทราบก่อนใช้งานจริง

- โค้ดนี้เป็น starter ที่ใช้งานต่อยอดได้ ต้องทดสอบกับบัญชี Google/Cloudflare ของคุณก่อนเปิดให้คนทั่วไป
- ตั้งค่า Telegram webhook secret และเก็บ secrets ใน Cloudflare เท่านั้น
- ห้ามเปิด Google Sheet เป็นสาธารณะ
- ควรจำกัดขนาด/ชนิดไฟล์, ทำ rate limit, เพิ่ม audit log และระบบแก้ไข/ลบรายการก่อนเปิดสาธารณะ
- การอ่านสลิปไม่ใช่การยืนยันว่าเงินจริงเข้าบัญชีแล้ว ผู้ใช้ต้องตรวจสอบก่อนยืนยันทุกครั้ง
- Google Sheets เหมาะกับเริ่มต้นและปริมาณข้อมูลไม่สูงมาก หากมีผู้ใช้/รายการจำนวนมากควรย้ายฐานข้อมูลไป D1/Postgres
- Dashboard ปัจจุบันเป็นแบบอ่านอย่างเดียว และดึงรายการล่าสุดได้สูงสุด 500 รายการต่อผู้ใช้
