# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Tổng quan

Đây là ứng dụng lab/demo cho kiến trúc 3 tầng trên AWS. Hạ tầng gồm VPC, EC2 Auto Scaling Group đứng sau ALB, Aurora MySQL (có endpoint writer và reader riêng) và ElastiCache (Valkey/Redis). Kịch bản demo là một ứng dụng đặt hàng "flash sale". Comment trong code và chuỗi giao diện đều viết bằng tiếng Việt.

## Lệnh

Backend (`backend/`):

```bash
npm install
npm start          # chạy node app.js, lắng nghe ở 0.0.0.0:$PORT (mặc định 3000)
mysql -h <writer-endpoint> -u <user> -p < init.sql   # tạo DB flashsale, các bảng và dữ liệu sản phẩm mẫu
```

Dự án không có bước build, linter hay bộ test. Front-end không có `package.json`. File `front-end/index.tsx` là một component React độc lập (default export `App`, dùng class Tailwind và `lucide-react`). File này được dùng bằng cách dán vào một sandbox React/Tailwind, không build trong repo.

## Kiến trúc

**Backend** (`backend/app.js`, toàn bộ nằm trong một file Express). Cấu hình đọc từ `backend/.env` qua dotenv, gồm các key: `PORT`, `DB_WRITER_HOST`, `DB_READER_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `REDIS_HOST`, `REDIS_PORT`.

- Có hai pool `mysql2` dùng chung một cấu hình gốc: `writerPool` cho thao tác ghi và `readerPool` cho thao tác đọc. Khi thêm query mới, giữ nguyên cách tách này vì đây là điểm chính của demo.
- Client `ioredis` kết nối với `tls: {}` vì ElastiCache trong setup này bắt buộc TLS, kể cả Valkey Serverless.
- Các endpoint:
  - `GET /health`: health check cho ALB target group, trả về `os.hostname()`.
  - `GET /products`: dùng cache-aside. Đọc key Redis `products:list` (TTL 60 giây). Nếu cache miss thì query Aurora reader rồi ghi kết quả vào cache.
  - `POST /orders`: chạy transaction trên writer. Trừ tồn kho với điều kiện `stock >= ?`, thêm bản ghi đơn hàng, sau đó `DEL products:list` để xóa cache.
  - `GET /stress?ms=N`: chạy vòng lặp chiếm CPU để kích hoạt ASG scale.
- Mọi response đều có trường `instance: os.hostname()` để giao diện hiển thị việc ALB phân tải giữa các instance. Giữ nguyên trường này cùng `source` và `latency_ms` vì front-end hiển thị chúng.
- Tùy chọn `decimalNumbers: true` giúp `price` trả về kiểu số thay vì chuỗi.

**Schema** (`backend/init.sql`): DB `flashsale` có hai bảng `products(id, name, price, stock)` và `orders(id, product_id FK, quantity, created_at)`, kèm 3 sản phẩm mẫu. Hằng `INITIAL_MOCK_PRODUCTS` ở front-end sao chép dữ liệu mẫu này, nên khi sửa một bên phải sửa cả bên kia.

**Front-end** (`front-end/index.tsx`): có hai chế độ. Chế độ Mock (`isMockMode`, là mặc định) giả lập EC2 instance, cache hit/miss và độ trễ hoàn toàn trên trình duyệt. Chế độ Live gọi 4 endpoint của backend qua URL ALB do người dùng nhập. Vì vậy backend bật CORS cho mọi origin.

## Lưu ý về repo

Thư mục `backend/` có một `.git` lồng bên trong, trỏ cùng remote `origin` (`github.com/tqhuy3193/order-app`) với repo gốc. Hãy kiểm tra mình đang ở repo nào trước khi commit.
