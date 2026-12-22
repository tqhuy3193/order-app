require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const Redis = require('ioredis');
const os = require('os');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = Number(process.env.PORT) || 3000;
const CACHE_KEY = 'products:list';
const CACHE_TTL = 60; // Giây

// Cấu hình dùng chung cho Aurora MySQL Pool
const mysqlBaseConfig = {
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  decimalNumbers: true // Trả về kiểu số cho cột DECIMAL (price)
};

// 1. Aurora Writer Pool (dùng cho thao tác Ghi)
const writerPool = mysql.createPool({
  ...mysqlBaseConfig,
  host: process.env.DB_WRITER_HOST
});

// 2. Aurora Reader Pool (dùng cho thao tác Đọc)
const readerPool = mysql.createPool({
  ...mysqlBaseConfig,
  host: process.env.DB_READER_HOST
});

// 3. Amazon ElastiCache (Valkey / Redis)
// Cluster mode enabled (endpoint "clustercfg.*") bắt buộc dùng Redis.Cluster,
// còn cluster mode disabled / Serverless dùng client node đơn.
// Có thể ép chế độ bằng REDIS_CLUSTER=true|false trong .env.
const REDIS_HOST = process.env.REDIS_HOST;
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6379;
const REDIS_CLUSTER = process.env.REDIS_CLUSTER
  ? process.env.REDIS_CLUSTER === 'true'
  : String(REDIS_HOST).startsWith('clustercfg.');

const redis = REDIS_CLUSTER
  ? new Redis.Cluster([{ host: REDIS_HOST, port: REDIS_PORT }], {
      // Giữ nguyên hostname thay vì tự resolve ra IP
      dnsLookup: (address, callback) => callback(null, address),
      redisOptions: {
        // Cluster trả danh sách node bằng IP; ép kiểm tra chứng chỉ theo tên endpoint
        // (chứng chỉ wildcard *.<cluster>.xxx.cache.amazonaws.com) để TLS không lỗi "does not match altnames"
        tls: { servername: REDIS_HOST },
        connectTimeout: 5000
      },
      // Mặc định 1000ms, hay không đủ cho bắt tay TLS -> "Failed to refresh slots cache" -> cluster không bao giờ ready
      slotsRefreshTimeout: 5000,
      clusterRetryStrategy: (times) => Math.min(times * 100, 3000)
    })
  : new Redis({
      host: REDIS_HOST,
      port: REDIS_PORT,
      tls: {},
      retryStrategy: (times) => Math.min(times * 100, 3000)
    });

console.log(`ElastiCache mode: ${REDIS_CLUSTER ? 'cluster' : 'single-node'} (${REDIS_HOST}:${REDIS_PORT})`);

redis.on('connect', () => console.log('Connected to Amazon ElastiCache'));
redis.on('error', (err) => console.error('ElastiCache Error:', err.message));
redis.on('ready', () => console.log('ElastiCache ready'));
if (REDIS_CLUSTER) {
  // Lỗi chi tiết của từng node (TLS, timeout, DNS...); sự kiện 'error' chung chỉ báo "Failed to refresh slots cache"
  redis.on('node error', (err, node) => console.error(`ElastiCache node error [${node}]:`, err.message));
}

// Giới hạn thời gian chờ mỗi lệnh cache: khi cache chưa sẵn sàng, lệnh nằm trong hàng đợi
// nên cần cắt sớm để trả lỗi rõ ràng thay vì treo tới khi ALB trả 504
const REDIS_COMMAND_TIMEOUT_MS = 3000;
const withCacheTimeout = (promise) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error(`ElastiCache timeout sau ${REDIS_COMMAND_TIMEOUT_MS}ms (status: ${redis.status})`)),
        REDIS_COMMAND_TIMEOUT_MS
      )
    )
  ]);

// ==========================================
// API 1: Health Check cho ALB Target Group
// ==========================================
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    instance: os.hostname(),
    timestamp: new Date().toISOString()
  });
});

// ==========================================
// API 2: Lấy danh sách sản phẩm (Cache-Aside)
// ==========================================
app.get('/products', async (req, res) => {
  const startTime = Date.now();
  try {
    // Bước 1: Kiểm tra ElastiCache trước
    const cachedData = await withCacheTimeout(redis.get(CACHE_KEY));
    if (cachedData) {
      return res.json({
        source: 'ElastiCache (Cache Hit)',
        instance: os.hostname(),
        latency_ms: Date.now() - startTime,
        data: JSON.parse(cachedData)
      });
    }

    // Bước 2: Cache Miss -> Đọc từ Aurora Reader Endpoint
    const [rows] = await readerPool.query(
      'SELECT id, name, price, stock FROM products ORDER BY id ASC'
    );

    // Bước 3: Lưu kết quả vào ElastiCache kèm TTL
    await withCacheTimeout(redis.set(CACHE_KEY, JSON.stringify(rows), 'EX', CACHE_TTL));

    res.json({
      source: 'Aurora Reader (Cache Miss)',
      instance: os.hostname(),
      latency_ms: Date.now() - startTime,
      data: rows
    });
  } catch (err) {
    console.error('GET /products error:', err);
    res.status(500).json({ error: 'Database or Cache error', detail: err.message, instance: os.hostname() });
  }
});

// ==========================================
// API 3: Tạo đơn hàng (Aurora Writer + Xóa Cache)
// ==========================================
app.post('/orders', async (req, res) => {
  const { product_id, quantity } = req.body;
  if (!product_id || !quantity || quantity <= 0) {
    return res.status(400).json({ error: 'Invalid product_id or quantity' });
  }

  let conn;
  try {
    conn = await writerPool.getConnection();
    await conn.beginTransaction();

    // Trừ tồn kho trên Aurora Writer
    const [updateResult] = await conn.query(
      'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
      [quantity, product_id, quantity]
    );

    if (updateResult.affectedRows === 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Out of stock or product not found' });
    }

    // Tạo bản ghi đơn hàng mới
    const [orderResult] = await conn.query(
      'INSERT INTO orders (product_id, quantity) VALUES (?, ?)',
      [product_id, quantity]
    );

    await conn.commit();

    // Xóa Cache cũ để lần đọc tiếp theo lấy tồn kho mới nhất
    await withCacheTimeout(redis.del(CACHE_KEY));

    res.status(201).json({
      message: 'Order created successfully',
      order_id: orderResult.insertId,
      cache_invalidated: true,
      instance: os.hostname()
    });
  } catch (err) {
    if (conn) {
      await conn.rollback().catch(() => {});
    }
    console.error('POST /orders error:', err);
    res.status(500).json({ error: 'Order failed', detail: err.message, instance: os.hostname() });
  } finally {
    if (conn) conn.release();
  }
});

// ==========================================
// API 4: Giả lập tải CPU cho Auto Scaling
// ==========================================
app.get('/stress', (req, res) => {
  const durationMs = parseInt(req.query.ms, 10) || 2000;
  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    Math.sqrt(Math.random() * Math.random());
  }
  res.json({
    message: `CPU stressed for ${durationMs}ms`,
    instance: os.hostname()
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT} | Host: ${os.hostname()}`);
});