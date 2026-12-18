🚌 MUT Shuttle Bus System

ระบบต้นแบบการจองรถรับ-ส่ง (Shuttle Bus) พัฒนาด้วย React + TypeScript + Vite เชื่อมต่อกับ Express API และฐานข้อมูล Oracle Database 19c โดยรองรับการทำงานสำหรับผู้โดยสาร (Passenger) และคนขับ (Driver) ผ่าน Oracle API อย่างเต็มรูปแบบ รวมถึงระบบผู้ดูแลระบบ (Admin) และโหมดข้อมูลจำลอง (Mock Flow)

📋 ความต้องการของระบบ (Requirements)

Node.js และ npm

การเข้าถึงฐานข้อมูล Oracle Database 19c

ไดรเวอร์ Oracle oracledb สำหรับ Node.js (ติดตั้งให้อัตโนมัติเมื่อรัน npm install)

🗄️ การเตรียมฐานข้อมูล (Oracle Schema)

ตรวจสอบว่าคุณเชื่อมต่อ SQL Developer เข้ากับ Schema ของ Mini Project ที่ยังว่างอยู่

เปิดไฟล์ database.sql จากในโปรเจกต์

กด Run Script (F5) (ทำเฉพาะตอนตั้งค่า Schema ใหม่ที่ยังว่างอยู่เท่านั้น) โดยสคริปต์จะสร้างตาราง, Constraints และ Indexes ให้ โดยไม่มีคำสั่ง DROP และไม่มีการใส่ข้อมูลเริ่มต้น (Seed)

สำหรับ Schema เดิมที่มีอยู่แล้ว ให้รันไฟล์ Migration ตามลำดับ (รันเพียงครั้งเดียว):

migrations/002_booking_detail_seat_count.sql — อัปเดตโครงสร้างจากการจองแบบระบุเลขที่นั่ง เป็นการเก็บจำนวนที่นั่ง

migrations/004_web_visibility_and_admin_updates.sql — เพิ่มระบบซ่อนรายการบนเว็บ (Web-only hide tracking) โดยไม่ลบหรือแก้ไขข้อมูลจริงใน Oracle

หมายเหตุเกี่ยวกับโครงสร้างข้อมูล:

ระยะเวลาเส้นทาง: คำนวณจากการ Query ตาราง ROUTE ร่วมกับ ROUTE_STOP โดยใช้ SUM(MINUTES_FROM_PREV) และ COUNT(ROUTE_STOP_ID) (ไม่จำเป็นต้องสร้าง View)

การจอง (BOOKING_DETAIL): เก็บเป็นจำนวนที่นั่งต่อรอบและช่วงเส้นทาง (ไม่เก็บเลขที่นั่งรายบุคคล) โดยสถานะ 0 หมายถึงยกเลิกและคืนที่นั่งกลับสู่ความจุของรอบนั้น

⚙️ การตั้งค่าและเริ่มต้นใช้งาน (Setup & Start)

คัดลอกไฟล์ .env.example แล้วเปลี่ยนชื่อเป็น .env

กำหนดค่าตัวแปรสภาพแวดล้อมใน .env (ห้าม Commit ไฟล์นี้ขึ้น Git):

ORACLE_USER

ORACLE_PASSWORD

ORACLE_CONNECT_STRING

API_PORT

ติดตั้ง Dependencies:

npm install



รัน Express API (ใน Terminal ที่ 1):

npm run dev:api



ตรวจสอบการทำงานได้ที่ http://localhost:<API_PORT>/api/health (ระบบจะทดสอบด้วยคำสั่ง SELECT 1 FROM DUAL)

รัน React UI (ใน Terminal ที่ 2):

npm run dev



(Vite จะทำการ Proxy /api ไปยังพอร์ตที่ตั้งไว้ใน .env โดยอัตโนมัติ)

🔌 API Endpoints (Phase 2)

API ทั้งหมดที่เชื่อมต่อฐานข้อมูลทำงานผ่าน Oracle และใช้ Bearer Token ใน Authorization Header (Session เก็บไว้ในหน่วยความจำ 12 ชั่วโมง และจะถูกรีเซ็ตเมื่อ API รีสตาร์ท)

การยืนยันตัวตน (Authentication)

POST /api/auth/passenger/login — เข้าสู่ระบบสำหรับผู้โดยสาร

POST /api/auth/driver/login — เข้าสู่ระบบสำหรับคนขับ

GET /api/auth/me — ตรวจสอบข้อมูลผู้ใช้ปัจจุบัน

POST /api/auth/logout — ออกจากระบบ

เส้นทางและรอบรถ (Routes & Trips)

GET /api/routes — ดึงข้อมูลเส้นทางทั้งหมด

GET /api/routes/:routeId/stops — ดึงจุดจอดของเส้นทาง

GET /api/trips — ดึงรอบรถที่เปิดให้บริการ

GET /api/trips/:tripId/seats — ตรวจสอบที่นั่งคงเหลือของรอบรถ

การจองตั๋ว (Bookings)

POST /api/bookings — สร้างการจองใหม่ (ส่ง pickup_route_stop_id และ dropoff_route_stop_id เพื่อความชัดเจนหากมีจุดจอดซ้ำ)

GET /api/bookings/me?filter=upcoming|completed|cancelled — ดูรายการจองของผู้ใช้

POST /api/bookings/:bookingId/cancel — ยกเลิกการจอง

POST /api/bookings/:bookingId/hide — ซ่อนตั๋วเฉพาะฝั่งผู้ใช้ (ข้อมูลจริงใน Oracle ยังคงอยู่)

สำหรับคนขับ (Driver)

ต้องมีสิทธิ์แก้ไขใน ROLE_PERMISSION สำหรับรหัสหน้าจอ 8820

GET /api/driver/trips — ดูรอบรถที่ได้รับมอบหมาย

GET /api/driver/trips/:tripId/passengers — ดูรายชื่อผู้โดยสารในรอบรถ

POST /api/driver/trips/:tripId/start — เริ่มออกเดินทาง

POST /api/driver/trips/:tripId/check-in — เช็กอินผู้โดยสาร (รองรับสแกน QR Code หรือกรอกรหัสจองด้วยตนเอง)

POST /api/driver/trips/:tripId/alight — บันทึกผู้โดยสารลงรถ

POST /api/driver/trips/:tripId/finish — สิ้นสุดรอบการเดินรถ

สำหรับผู้ดูแลระบบ (Admin)

/api/admin/* — จัดการข้อมูลหลัก (Create/Update), สิทธิ์การใช้งาน และเปลี่ยนสถานะรอบรถ (การซ่อนข้อมูลบนเว็บจะไม่ลบข้อมูลจริงใน Oracle)

กฎทางธุรกิจและความปลอดภัย:

รหัสผ่าน: เข้ารหัสและตรวจสอบด้วย scrypt$16384$8$1$<salt>$<key> ไม่มีการเก็บหรือส่งคืนรหัสผ่านแบบ Plaintext

เงื่อนไขการจอง: จองได้ 1–4 ที่นั่งต่อรายการ, มีเวลาปิดรับจอง 20 นาทีก่อนเวลารับ, ตรวจสอบลำดับจุดจอด และล็อกแถวข้อมูลรอบรถขณะตัดที่นั่ง

🧪 ข้อมูลจำลองและการทดสอบ (Development Seed & E2E)

กำหนดค่า DEV_SEED_PASSWORD (ความยาวอย่างน้อย 12 ตัวอักษร) ในไฟล์ .env จากนั้นใช้งานสคริปต์ต่อไปนี้:

คำสั่ง

รายละเอียด

npm run seed:dev

สร้างบัญชีและข้อมูลจำลองสำหรับพัฒนา (ใช้ MERGE ปลอดภัยต่อการรันซ้ำ)

npm run seed:booking-demo

สร้างรอบรถและเส้นทางตัวอย่าง 3 เส้นทาง ตั้งแต่วันนี้ถึงวันที่ 5 ของเดือนถัดไป

npm run seed:trips

คัดลอกรูปแบบตารางเดินรถจากวันที่ยุ่งที่สุดใน 7 วันที่ผ่านมา เพื่อเติมรอบรถล่วงหน้า (ระบุวันที่สิ้นสุดได้ เช่น npx tsx scripts/seed-trip-schedule.ts 2026-10-09)

npm run test:e2e:dev

ทดสอบระบบสร้าง/อ่าน QR Code และวงจรการเช็กอินกับฐานข้อมูลจริง (ต้องเปิด API ไว้ก่อน)

บัญชีผู้ใช้สำหรับทดสอบ (Development Accounts)

(ใช้รหัสผ่านที่ตั้งไว้ใน DEV_SEED_PASSWORD)

ผู้โดยสาร: dev.passenger@example.test

คนขับ: dev.driver@example.test

ผู้ดูแลระบบ: dev.admin@example.test

✅ การตรวจสอบโค้ด (Checks)

npm run lint — ตรวจสอบ TypeScript ของฝั่งแอปพลิเคชัน (UI)

npm run build — Build ฝั่ง Frontend ด้วย Vite

npm run build:api — ตรวจสอบ TypeScript ของฝั่ง API

ข้อจำกัดและแผนในอนาคต:

การสแกน QR Code ผ่านกล้องต้องใช้งานบน HTTPS หรือ localhost เท่านั้น

ระบบรายงานที่ดึงจากฐานข้อมูลจริงและฟีเจอร์สแกนกล้องขั้นสูงยังอยู่ในแผนการพัฒนาต่อยอด

ข้อมูล UI Mock เดิมยังคงอยู่ที่ src/data/mockDatabase.ts และ Type ของ Oracle อยู่ที่ src/types/schema.ts
