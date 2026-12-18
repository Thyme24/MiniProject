<div align="center">

# 🚌 MUT Shuttle Bus System

ระบบต้นแบบจองและจัดการรถรับ-ส่ง (Shuttle Bus) พัฒนาด้วย **React + TypeScript + Vite** เชื่อมต่อกับ **Express API** และ **Oracle Database 19c**

![React](https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white)
![Express](https://img.shields.io/badge/Express-000000?style=for-the-badge&logo=express&logoColor=white)
![Oracle](https://img.shields.io/badge/Oracle_19c-F80000?style=for-the-badge&logo=oracle&logoColor=white)

</div>

---

## 📋 ภาพรวมระบบ

โปรเจกต์นี้รองรับการทำงานทั้งฝั่ง **ผู้โดยสาร (Passenger)** และ **พนักงานขับรถ (Driver)** โดยเชื่อมต่อกับฐานข้อมูล Oracle จริงผ่าน API ส่วนหน้า **ผู้ดูแลระบบ (Admin)** และโฟลว์สำหรับออกแบบ/Mock ยังคงใช้งานได้ตามปกติ

| บทบาท | การเชื่อมต่อ | ความสามารถหลัก |
| :--- | :--- | :--- |
| **ผู้โดยสาร** | Oracle API | เข้าสู่ระบบ, ค้นหาเที่ยวรถ/ที่นั่ง, จอง (1–4 ที่นั่ง), ดูตั๋ว QR Code, ยกเลิก/ซ่อนตั๋ว |
| **คนขับรถ** | Oracle API | ดูเที่ยวรถ, ดูรายชื่อผู้โดยสาร, เริ่ม/จบเที่ยว, สแกน QR หรือกรอกรหัสเช็กอิน |
| **Admin** | Oracle API / Mock | จัดการข้อมูลหลัก (Employee, Position, Department), สิทธิ์การใช้งาน และสถานะเที่ยวรถ |

---

## 🛠️ สิ่งที่ต้องมี (Requirements)

- **Node.js** และ **npm**
- **Oracle Database 19c**
- Driver `oracledb` สำหรับ Node.js (ติดตั้งมาพร้อมกับ dependencies ของโปรเจกต์)

---

## 🗄️ การตั้งค่าฐานข้อมูล Oracle

1. เชื่อมต่อ **SQL Developer** ไปยัง Mini Project schema ที่ยังว่างอยู่
2. เปิดไฟล์ `database.sql` ใน SQL Developer
3. กด **Run Script (F5)** *(เฉพาะตอนสร้าง schema ใหม่เท่านั้น หากมีอยู่แล้วห้ามรันซ้ำ)*
   - หากอัปเดตจาก schema เดิมแบบระบุเลขที่นั่ง ให้รัน [migrations/002_booking_detail_seat_count.sql](migrations/002_booking_detail_seat_count.sql) ครั้งเดียว
   - หากต้องการเพิ่มระบบซ่อนรายการเฉพาะบนเว็บ ให้รัน [migrations/004_web_visibility_and_admin_updates.sql](migrations/004_web_visibility_and_admin_updates.sql) ครั้งเดียว
4. ไฟล์ `database.sql` ไม่มีคำสั่ง `DROP` และไม่มีข้อมูลจำลอง (ข้อมูลตัวอย่างสำหรับ UI อยู่ใน `src/data/mockDatabase.ts`)

> **หมายเหตุโครงสร้างข้อมูล:** ระยะเวลาเดินทางคำนวณจาก `ROUTE` และ `ROUTE_STOP` โดยใช้ `SUM(MINUTES_FROM_PREV)` และ `COUNT(ROUTE_STOP_ID)` (ไม่ต้องสร้าง View) ส่วนตาราง `BOOKING_DETAIL` เก็บเป็น *จำนวนที่นั่ง* (status `0` = ยกเลิก และคืนโควตาที่นั่งให้เที่ยวรถ)

---

## 🚀 การตั้งค่าและเริ่มต้นใช้งาน (API & UI)

1. คัดลอกไฟล์ `.env.example` ไปเป็น `.env`
2. กรอกค่าต่อไปนี้ใน `.env` *(ห้าม commit ไฟล์นี้ขึ้น Git)*:
   - `ORACLE_USER`
   - `ORACLE_PASSWORD`
   - `ORACLE_CONNECT_STRING`
   - `API_PORT`
3. ติดตั้ง dependencies:
   ```bash
   npm install
