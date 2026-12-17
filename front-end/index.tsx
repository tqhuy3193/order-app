import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Server,
  Database,
  Zap,
  Activity,
  RefreshCw,
  ShoppingCart,
  Cpu,
  CheckCircle2,
  AlertCircle,
  Clock,
  Terminal,
  Trash2,
  Cloud,
  Layers,
  Flame,
  Globe,
  Smartphone,
  Laptop,
  Headphones,
  RotateCcw,
  X,
  Play,
  Info
} from 'lucide-react';

// Dữ liệu sản phẩm mẫu ban đầu khớp với file init.sql
const INITIAL_MOCK_PRODUCTS = [
  { id: 1, name: 'iPhone 16 Pro', price: 999.0, stock: 50, maxStock: 50, type: 'phone' },
  { id: 2, name: 'MacBook Air M3', price: 1099.0, stock: 30, maxStock: 30, type: 'laptop' },
  { id: 3, name: 'AirPods Pro 2', price: 249.0, stock: 100, maxStock: 100, type: 'audio' }
];

// Danh sách các EC2 Instances giả lập nằm sau ALB trên 2 Availability Zones
const MOCK_EC2_INSTANCES = [
  'ip-10-0-3-14.ec2.internal',
  'ip-10-0-4-22.ec2.internal',
  'ip-10-0-3-89.ec2.internal'
];

const CACHE_TTL_SECONDS = 60;

// Helper định dạng thời gian cho Console Log
const formatTimestamp = (date = new Date()) => {
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
};

// Helper định dạng tiền tệ USD
const formatPrice = (price) => {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD'
  }).format(Number(price) || 0);
};

// Helper chọn icon theo tên sản phẩm
const getProductIcon = (name = '') => {
  const lower = name.toLowerCase();
  if (lower.includes('iphone') || lower.includes('phone')) return <Smartphone className="w-6 h-6 text-indigo-600" />;
  if (lower.includes('macbook') || lower.includes('laptop')) return <Laptop className="w-6 h-6 text-indigo-600" />;
  if (lower.includes('airpods') || lower.includes('audio')) return <Headphones className="w-6 h-6 text-indigo-600" />;
  return <Layers className="w-6 h-6 text-indigo-600" />;
};

// Helper tạo độ trễ ngẫu nhiên trong khoảng [min, max] ms
const sleepRandom = (min, max) => {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((resolve) => setTimeout(() => resolve(ms), ms));
};

export default function App() {
  // ==========================================
  // 1. Cấu hình Chế độ (Mock AWS vs Live ALB)
  // ==========================================
  const [isMockMode, setIsMockMode] = useState(true);
  const [albUrl, setAlbUrl] = useState('http://localhost:3000');

  // ==========================================
  // 2. State Nội bộ cho Bộ giả lập AWS (Mock Engine)
  // ==========================================
  const mockDbRef = useRef(INITIAL_MOCK_PRODUCTS.map((p) => ({ ...p })));
  const mockCacheRef = useRef({ data: null, expiresAt: 0 });
  const mockEc2IndexRef = useRef(0);
  const mockOrderIdRef = useRef(1000);

  const getNextMockInstance = () => {
    const inst = MOCK_EC2_INSTANCES[mockEc2IndexRef.current % MOCK_EC2_INSTANCES.length];
    mockEc2IndexRef.current += 1;
    return inst;
  };

  // ==========================================
  // 3. State Dữ liệu Ứng dụng & Telemetry
  // ==========================================
  const [products, setProducts] = useState([]);
  const [quantities, setQuantities] = useState({});
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [orderingId, setOrderingId] = useState(null);

  // Telemetry KPI
  const [telemetry, setTelemetry] = useState({
    source: 'Chưa có dữ liệu',
    sourceType: 'idle', // 'cache' | 'reader' | 'writer' | 'ec2' | 'idle'
    latencyMs: null,
    instance: '—',
    cacheState: 'Cold' // 'Warm' | 'Cold' | 'Invalidated'
  });

  // Đếm ngược TTL của ElastiCache (giây)
  const [cacheTtlLeft, setCacheTtlLeft] = useState(0);

  // Thông báo Toast/Banner
  const [banner, setBanner] = useState(null);

  // Health Check & Load Balancing Panel
  const [healthStats, setHealthStats] = useState({});
  const [isPingingHealth, setIsPingingHealth] = useState(false);
  const [lastHealthResult, setLastHealthResult] = useState(null);

  // Auto Scaling CPU Stress Test Panel
  const [stressDuration, setStressDuration] = useState(2000);
  const [stressConcurrency, setStressConcurrency] = useState(5);
  const [isStressing, setIsStressing] = useState(false);
  const [stressProgress, setStressProgress] = useState(0);
  const [stressSummary, setStressSummary] = useState(null);

  // Developer Request Logs
  const [logs, setLogs] = useState([]);

  // Hàm thêm bản ghi vào Console Log
  const addLog = useCallback((entry) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        time: formatTimestamp(),
        ...entry
      },
      ...prev.slice(0, 99) // Giữ tối đa 100 dòng log gần nhất
    ]);
  }, []);

  // Hiển thị thông báo banner
  const showBanner = useCallback((type, title, detail, meta = null) => {
    setBanner({ id: Date.now(), type, title, detail, meta });
  }, []);

  // Tự động cập nhật đồng hồ đếm ngược TTL của ElastiCache mỗi giây
  useEffect(() => {
    const timer = setInterval(() => {
      if (isMockMode) {
        const remaining = Math.max(0, Math.ceil((mockCacheRef.current.expiresAt - Date.now()) / 1000));
        setCacheTtlLeft(remaining);
        if (remaining === 0 && mockCacheRef.current.data !== null) {
          mockCacheRef.current.data = null;
          setTelemetry((prev) =>
            prev.cacheState === 'Warm' ? { ...prev, cacheState: 'Cold' } : prev
          );
        }
      } else {
        setCacheTtlLeft((prev) => {
          if (prev <= 1) {
            if (prev === 1) {
              setTelemetry((t) => (t.cacheState === 'Warm' ? { ...t, cacheState: 'Cold' } : t));
            }
            return 0;
          }
          return prev - 1;
        });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isMockMode]);

  // Chuẩn hóa Base URL cho chế độ Live API
  const getCleanBaseUrl = () => albUrl.trim().replace(/\/+$/, '');

  // ==========================================
  // API 1: GET /products (Cache-Aside)
  // ==========================================
  const fetchProducts = useCallback(async () => {
    setIsLoadingProducts(true);
    const reqStart = performance.now();

    try {
      let dataPayload;
      let status = 200;

      if (isMockMode) {
        const instance = getNextMockInstance();
        const now = Date.now();
        const isHit = mockCacheRef.current.data !== null && now < mockCacheRef.current.expiresAt;

        if (isHit) {
          const latency = await sleepRandom(2, 6);
          dataPayload = {
            source: 'ElastiCache (Cache Hit)',
            instance,
            latency_ms: latency,
            data: mockCacheRef.current.data.map((p) => ({ ...p }))
          };
        } else {
          const latency = await sleepRandom(35, 65);
          const freshRows = mockDbRef.current.map((p) => ({ ...p }));
          mockCacheRef.current = {
            data: freshRows,
            expiresAt: Date.now() + CACHE_TTL_SECONDS * 1000
          };
          setCacheTtlLeft(CACHE_TTL_SECONDS);
          dataPayload = {
            source: 'Aurora Reader (Cache Miss)',
            instance,
            latency_ms: latency,
            data: freshRows
          };
        }
      } else {
        const res = await fetch(`${getCleanBaseUrl()}/products`);
        status = res.status;
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || `HTTP ${res.status}`);
        }
        dataPayload = await res.json();
        if (dataPayload.latency_ms === undefined) {
          dataPayload.latency_ms = Math.round(performance.now() - reqStart);
        }
      }

      const items = Array.isArray(dataPayload.data) ? dataPayload.data : [];
      setProducts(items);

      // Giữ số lượng mua hiện tại hợp lệ với tồn kho mới
      setQuantities((prev) => {
        const next = { ...prev };
        items.forEach((p) => {
          const current = next[p.id] || 1;
          next[p.id] = p.stock > 0 ? Math.min(current, p.stock) : 0;
        });
        return next;
      });

      const isCacheHit = (dataPayload.source || '').toLowerCase().includes('elasticache');
      if (!isMockMode && !isCacheHit) {
        setCacheTtlLeft(CACHE_TTL_SECONDS);
      }

      setTelemetry({
        source: dataPayload.source || 'Unknown',
        sourceType: isCacheHit ? 'cache' : 'reader',
        latencyMs: dataPayload.latency_ms,
        instance: dataPayload.instance || '—',
        cacheState: 'Warm'
      });

      addLog({
        method: 'GET',
        path: '/products',
        status,
        source: isCacheHit ? 'ElastiCache' : 'Aurora Reader',
        sourceType: isCacheHit ? 'cache' : 'reader',
        instance: dataPayload.instance || '—',
        latencyMs: dataPayload.latency_ms
      });
    } catch (err) {
      const elapsed = Math.round(performance.now() - reqStart);
      showBanner(
        'error',
        'Không thể tải danh sách sản phẩm',
        `${err.message}. ${!isMockMode ? 'Hãy kiểm tra lại ALB URL và cấu hình CORS trên máy chủ Express.' : ''}`
      );
      addLog({
        method: 'GET',
        path: '/products',
        status: 500,
        source: 'Error',
        sourceType: 'error',
        instance: '—',
        latencyMs: elapsed
      });
    } finally {
      setIsLoadingProducts(false);
    }
  }, [isMockMode, albUrl, addLog, showBanner]);

  // Tự động tải danh sách sản phẩm lần đầu khi khởi động hoặc đổi chế độ
  useEffect(() => {
    fetchProducts();
  }, [isMockMode]);

  // ==========================================
  // API 2: POST /orders (Aurora Writer + Cache Invalidation)
  // ==========================================
  const handlePlaceOrder = async (product) => {
    const qty = Number(quantities[product.id] || 1);
    if (qty <= 0 || qty > product.stock) {
      showBanner('error', 'Số lượng không hợp lệ', `Vui lòng chọn số lượng từ 1 đến ${product.stock}.`);
      return;
    }

    setOrderingId(product.id);
    const reqStart = performance.now();

    try {
      let result;
      let status = 201;
      let latencyMs = 0;

      if (isMockMode) {
        latencyMs = await sleepRandom(40, 70);
        const instance = getNextMockInstance();
        const dbItem = mockDbRef.current.find((p) => p.id === product.id);

        if (!dbItem || dbItem.stock < qty) {
          status = 400;
          addLog({
            method: 'POST',
            path: '/orders',
            status: 400,
            source: 'Aurora Writer',
            sourceType: 'writer',
            instance,
            latencyMs
          });
          showBanner('error', 'Đặt hàng thất bại', 'Sản phẩm đã hết hàng hoặc không đủ tồn kho trên Aurora Writer.');
          return;
        }

        // Trừ tồn kho trên Aurora Writer giả lập
        dbItem.stock -= qty;
        mockOrderIdRef.current += 1;

        // Xóa Cache (Cache Invalidation)
        mockCacheRef.current = { data: null, expiresAt: 0 };
        setCacheTtlLeft(0);

        result = {
          message: 'Order created successfully',
          order_id: mockOrderIdRef.current,
          cache_invalidated: true,
          instance
        };
      } else {
        const res = await fetch(`${getCleanBaseUrl()}/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ product_id: product.id, quantity: qty })
        });
        status = res.status;
        latencyMs = Math.round(performance.now() - reqStart);
        result = await res.json().catch(() => ({}));

        if (!res.ok) {
          addLog({
            method: 'POST',
            path: '/orders',
            status,
            source: 'Aurora Writer',
            sourceType: 'error',
            instance: result.instance || '—',
            latencyMs
          });
          showBanner('error', 'Đặt hàng thất bại', result.error || `Lỗi HTTP ${status}`);
          return;
        }
        setCacheTtlLeft(0);
      }

      // Cập nhật giao diện tồn kho ngay sau khi ghi thành công
      setProducts((prev) =>
        prev.map((p) => (p.id === product.id ? { ...p, stock: Math.max(0, p.stock - qty) } : p))
      );

      setTelemetry({
        source: 'Aurora Writer (Write + DEL Cache)',
        sourceType: 'writer',
        latencyMs,
        instance: result.instance || '—',
        cacheState: 'Invalidated'
      });

      addLog({
        method: 'POST',
        path: '/orders',
        status,
        source: 'Aurora Writer',
        sourceType: 'writer',
        instance: result.instance || '—',
        latencyMs
      });

      showBanner(
        'success',
        `Đặt hàng thành công #${result.order_id}`,
        `Đã mua ${qty} × ${product.name}. Dữ liệu đã được ghi vào Aurora Writer và xóa khỏi ElastiCache — lần gọi GET /products tiếp theo sẽ là Cache Miss.`,
        {
          orderId: result.order_id,
          instance: result.instance,
          cacheInvalidated: result.cache_invalidated !== false
        }
      );
    } catch (err) {
      const elapsed = Math.round(performance.now() - reqStart);
      showBanner('error', 'Lỗi kết nối khi đặt hàng', err.message);
      addLog({
        method: 'POST',
        path: '/orders',
        status: 500,
        source: 'Error',
        sourceType: 'error',
        instance: '—',
        latencyMs: elapsed
      });
    } finally {
      setOrderingId(null);
    }
  };

  // ==========================================
  // API 3: GET /health (ALB Load Balancing Test)
  // ==========================================
  const pingHealthOnce = async () => {
    const reqStart = performance.now();
    if (isMockMode) {
      const latencyMs = await sleepRandom(8, 18);
      const instance = getNextMockInstance();
      return {
        status: 200,
        latencyMs,
        data: { status: 'OK', instance, timestamp: new Date().toISOString() }
      };
    } else {
      const res = await fetch(`${getCleanBaseUrl()}/health`);
      const latencyMs = Math.round(performance.now() - reqStart);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { status: res.status, latencyMs, data };
    }
  };

  const handleHealthCheck = async (times = 1) => {
    setIsPingingHealth(true);
    try {
      for (let i = 0; i < times; i++) {
        const { status, latencyMs, data } = await pingHealthOnce();
        const inst = data.instance || 'unknown-ec2';

        setHealthStats((prev) => ({
          ...prev,
          [inst]: (prev[inst] || 0) + 1
        }));

        setLastHealthResult({
          status: data.status || 'OK',
          instance: inst,
          latencyMs,
          time: formatTimestamp()
        });

        setTelemetry((prev) => ({
          ...prev,
          source: 'EC2 Health Check (ALB)',
          sourceType: 'ec2',
          latencyMs,
          instance: inst
        }));

        addLog({
          method: 'GET',
          path: '/health',
          status,
          source: 'EC2',
          sourceType: 'ec2',
          instance: inst,
          latencyMs
        });
      }
    } catch (err) {
      showBanner('error', 'Health Check thất bại', err.message);
      addLog({
        method: 'GET',
        path: '/health',
        status: 500,
        source: 'Error',
        sourceType: 'error',
        instance: '—',
        latencyMs: 0
      });
    } finally {
      setIsPingingHealth(false);
    }
  };

  // ==========================================
  // API 4: GET /stress (Auto Scaling CPU Test)
  // ==========================================
  const handleStressTest = async () => {
    const ms = Math.max(500, Math.min(10000, Number(stressDuration) || 2000));
    const count = Math.max(1, Math.min(20, Number(stressConcurrency) || 5));

    setIsStressing(true);
    setStressProgress(0);
    setStressSummary(null);

    let completed = 0;
    const hitInstances = {};
    const latencies = [];
    let failed = 0;

    const runOne = async () => {
      const start = performance.now();
      try {
        let instance = '—';
        let status = 200;
        let latencyMs = 0;

        if (isMockMode) {
          // Giả lập thời gian tính toán CPU thực tế (tối đa 3.5s để UI mượt mà nếu user nhập quá lớn)
          const simDelay = Math.min(ms, 3500) + Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, simDelay));
          latencyMs = ms + Math.floor(Math.random() * 90);
          instance = getNextMockInstance();
        } else {
          const res = await fetch(`${getCleanBaseUrl()}/stress?ms=${ms}`);
          status = res.status;
          latencyMs = Math.round(performance.now() - start);
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          instance = json.instance || '—';
        }

        hitInstances[instance] = (hitInstances[instance] || 0) + 1;
        latencies.push(latencyMs);

        addLog({
          method: 'GET',
          path: `/stress?ms=${ms}`,
          status,
          source: 'EC2 CPU Stress',
          sourceType: 'ec2',
          instance,
          latencyMs
        });
      } catch (err) {
        failed += 1;
        addLog({
          method: 'GET',
          path: `/stress?ms=${ms}`,
          status: 500,
          source: 'Error',
          sourceType: 'error',
          instance: '—',
          latencyMs: Math.round(performance.now() - start)
        });
      } finally {
        completed += 1;
        setStressProgress(Math.round((completed / count) * 100));
      }
    };

    await Promise.all(Array.from({ length: count }, () => runOne()));

    const avgLatency = latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : 0;

    setStressSummary({
      total: count,
      succeeded: count - failed,
      failed,
      avgLatency,
      instances: hitInstances
    });

    if (latencies.length > 0) {
      const topInst = Object.keys(hitInstances)[0] || '—';
      setTelemetry((prev) => ({
        ...prev,
        source: `EC2 CPU Stress (${count} reqs)`,
        sourceType: 'ec2',
        latencyMs: avgLatency,
        instance: topInst
      }));
    }

    setIsStressing(false);
  };

  // Reset dữ liệu giả lập về ban đầu
  const handleResetMock = () => {
    mockDbRef.current = INITIAL_MOCK_PRODUCTS.map((p) => ({ ...p }));
    mockCacheRef.current = { data: null, expiresAt: 0 };
    setCacheTtlLeft(0);
    setHealthStats({});
    setStressSummary(null);
    setTelemetry({
      source: 'Đã đặt lại dữ liệu Lab',
      sourceType: 'idle',
      latencyMs: null,
      instance: '—',
      cacheState: 'Cold'
    });
    showBanner('info', 'Đã khôi phục môi trường giả lập', 'Tồn kho sản phẩm đã về mức ban đầu và ElastiCache đã được làm trống (Cold).');
    fetchProducts();
  };

  // Helper style badge theo loại nguồn dữ liệu
  const getSourceBadgeStyle = (type) => {
    switch (type) {
      case 'cache':
        return 'bg-emerald-100 text-emerald-800 border-emerald-200';
      case 'reader':
        return 'bg-amber-100 text-amber-800 border-amber-200';
      case 'writer':
        return 'bg-purple-100 text-purple-800 border-purple-200';
      case 'ec2':
        return 'bg-indigo-100 text-indigo-800 border-indigo-200';
      case 'error':
        return 'bg-rose-100 text-rose-800 border-rose-200';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  // Helper tính phần trăm và màu thanh tiến trình tồn kho
  const getStockBarMeta = (product) => {
    const max = product.maxStock || Math.max(product.stock, 50);
    const pct = Math.min(100, Math.max(0, Math.round((product.stock / max) * 100)));
    let barColor = 'bg-emerald-500';
    let textColor = 'text-emerald-700';
    if (pct <= 20) {
      barColor = 'bg-rose-500';
      textColor = 'text-rose-700';
    } else if (pct <= 50) {
      barColor = 'bg-amber-500';
      textColor = 'text-amber-700';
    }
    return { pct, barColor, textColor };
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans antialiased">
      {/* ==========================================
          1. TOP CONFIGURATION & MODE BAR
         ========================================== */}
      <header className="sticky top-0 z-30 bg-slate-900 text-white border-b border-slate-800 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            {/* Brand & Title */}
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 shadow-md shrink-0">
                <Cloud className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white leading-tight">
                  Flash Sale &amp; Order System — AWS 3-Tier Lab
                </h1>
                <p className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>VPC</span>
                  <span className="text-slate-600">•</span>
                  <span>ALB &amp; EC2 ASG</span>
                  <span className="text-slate-600">•</span>
                  <span>Aurora Writer/Reader</span>
                  <span className="text-slate-600">•</span>
                  <span>ElastiCache (Valkey/Redis)</span>
                </p>
              </div>
            </div>

            {/* Mode Switch & ALB URL Controls */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              {/* Toggle Switch */}
              <div className="inline-flex rounded-xl bg-slate-800 p-1 border border-slate-700">
                <button
                  type="button"
                  onClick={() => setIsMockMode(true)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    isMockMode
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  Chế độ Giả lập (Mock AWS)
                </button>
                <button
                  type="button"
                  onClick={() => setIsMockMode(false)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    !isMockMode
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  Kết nối AWS ALB thật (Live API)
                </button>
              </div>

              {/* Reset Button for Mock Mode */}
              {isMockMode && (
                <button
                  type="button"
                  onClick={handleResetMock}
                  title="Khôi phục dữ liệu giả lập ban đầu"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Lab
                </button>
              )}
            </div>
          </div>

          {/* ALB Base URL Input (chỉ hiện khi chọn Live API) */}
          {!isMockMode && (
            <div className="mt-3 pt-3 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center gap-2.5">
              <label htmlFor="alb-url" className="text-xs font-medium text-amber-300 shrink-0 flex items-center gap-1.5">
                <Server className="w-4 h-4" />
                ALB Base URL:
              </label>
              <input
                id="alb-url"
                type="text"
                value={albUrl}
                onChange={(e) => setAlbUrl(e.target.value)}
                placeholder="http://your-alb-dns.ap-southeast-1.elb.amazonaws.com"
                className="flex-1 bg-slate-950 border border-slate-700 focus:border-amber-400 focus:ring-1 focus:ring-amber-400 rounded-lg px-3 py-1.5 text-xs sm:text-sm font-mono text-white placeholder-slate-500 outline-none"
              />
              <button
                type="button"
                onClick={fetchProducts}
                className="px-3.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-semibold transition-colors cursor-pointer shrink-0"
              >
                Kết nối &amp; Tải dữ liệu
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* ==========================================
            TOAST / BANNER NOTIFICATION
           ========================================== */}
        {banner && (
          <div
            className={`rounded-xl border p-4 shadow-sm flex items-start justify-between gap-3 transition-all ${
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : banner.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-950'
                : 'bg-indigo-50 border-indigo-200 text-indigo-950'
            }`}
          >
            <div className="flex items-start gap-3">
              {banner.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              ) : banner.type === 'error' ? (
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
              )}
              <div>
                <h3 className="text-sm font-bold">{banner.title}</h3>
                <p className="text-xs sm:text-sm opacity-90 mt-0.5">{banner.detail}</p>
                {banner.meta && (
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    {banner.meta.orderId && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-white/80 border border-emerald-200 text-emerald-800">
                        Order ID: #{banner.meta.orderId}
                      </span>
                    )}
                    {banner.meta.instance && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-mono bg-white/80 border border-emerald-200 text-slate-700">
                        EC2: {banner.meta.instance}
                      </span>
                    )}
                    {banner.meta.cacheInvalidated && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-purple-100 border border-purple-200 text-purple-800">
                        <Trash2 className="w-3 h-3" />
                        Cache Invalidated
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="p-1 rounded-lg hover:bg-black/5 transition-colors cursor-pointer"
              aria-label="Đóng thông báo"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* ==========================================
            2. AWS TELEMETRY KPI STRIP (4 CARDS)
           ========================================== */}
        <section aria-label="AWS Telemetry KPIs" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 1: Nguồn dữ liệu gần nhất */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Nguồn dữ liệu gần nhất</span>
              <Database className="w-4 h-4 text-slate-400" />
            </div>
            <div className="mt-3">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${getSourceBadgeStyle(
                  telemetry.sourceType
                )}`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    telemetry.sourceType === 'cache'
                      ? 'bg-emerald-500'
                      : telemetry.sourceType === 'reader'
                      ? 'bg-amber-500'
                      : telemetry.sourceType === 'writer'
                      ? 'bg-purple-500'
                      : telemetry.sourceType === 'ec2'
                      ? 'bg-indigo-500'
                      : 'bg-slate-400'
                  }`}
                />
                {telemetry.source}
              </span>
            </div>
          </div>

          {/* Card 2: Độ trễ phản hồi */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Độ trễ phản hồi (Latency)</span>
              <Clock className="w-4 h-4 text-slate-400" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-extrabold tracking-tight text-slate-900">
                  {telemetry.latencyMs !== null ? telemetry.latencyMs : '—'}
                </span>
                <span className="text-xs font-semibold text-slate-500">ms</span>
              </div>
              {telemetry.latencyMs !== null && (
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    telemetry.latencyMs <= 10
                      ? 'bg-emerald-50 text-emerald-700'
                      : telemetry.latencyMs <= 80
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {telemetry.latencyMs <= 10
                    ? 'Siêu nhanh (RAM)'
                    : telemetry.latencyMs <= 80
                    ? 'Truy vấn DB'
                    : 'Tải cao'}
                </span>
              )}
            </div>
          </div>

          {/* Card 3: EC2 Instance xử lý */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>EC2 Instance xử lý (ALB Target)</span>
              <Server className="w-4 h-4 text-slate-400" />
            </div>
            <div className="mt-3">
              <div className="font-mono text-xs sm:text-sm font-bold text-indigo-700 bg-indigo-50/70 border border-indigo-100 rounded-lg px-2.5 py-1.5 truncate">
                {telemetry.instance}
              </div>
            </div>
          </div>

          {/* Card 4: Trạng thái ElastiCache (TTL) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Trạng thái ElastiCache (TTL)</span>
              <Zap className="w-4 h-4 text-slate-400" />
            </div>
            <div className="mt-2.5">
              <div className="flex items-center justify-between">
                <span
                  className={`text-sm font-bold ${
                    cacheTtlLeft > 0
                      ? 'text-emerald-700'
                      : telemetry.cacheState === 'Invalidated'
                      ? 'text-purple-700'
                      : 'text-slate-600'
                  }`}
                >
                  {cacheTtlLeft > 0
                    ? `Warm (${cacheTtlLeft}s)`
                    : telemetry.cacheState === 'Invalidated'
                    ? 'Invalidated (Đã xóa)'
                    : 'Cold (Chưa có cache)'}
                </span>
                <span className="text-[11px] text-slate-400 font-mono">TTL {CACHE_TTL_SECONDS}s</span>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-1.5 mt-2 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    cacheTtlLeft > 0 ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                  style={{ width: `${Math.round((cacheTtlLeft / CACHE_TTL_SECONDS) * 100)}%` }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* ==========================================
            3 & 4. MAIN WORKSPACE (PRODUCTS + LAB PANEL)
           ========================================== */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT / MAIN COLUMN (8 cols): Flash Sale Products & Order */}
          <section className="lg:col-span-8 bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Flame className="w-5 h-5 text-orange-500" />
                  Danh sách sản phẩm Flash Sale
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Nhấn tải lại 2 lần liên tiếp để quan sát <span className="font-semibold text-amber-700">Aurora Reader (Miss)</span> → <span className="font-semibold text-emerald-700">ElastiCache (Hit)</span>.
                </p>
              </div>
              <button
                type="button"
                onClick={fetchProducts}
                disabled={isLoadingProducts}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white shadow-sm transition-all cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-4 h-4 ${isLoadingProducts ? 'animate-spin' : ''}`} />
                Tải lại sản phẩm (GET /products)
              </button>
            </div>

            <div className="p-5">
              {products.length === 0 ? (
                <div className="text-center py-12 text-slate-400">
                  <Database className="w-10 h-10 mx-auto mb-2 opacity-40" />
                  <p className="text-sm font-medium">Chưa có sản phẩm nào được tải.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                  {products.map((product) => {
                    const { pct, barColor, textColor } = getStockBarMeta(product);
                    const qty = quantities[product.id] ?? (product.stock > 0 ? 1 : 0);
                    const isOutOfStock = product.stock <= 0;
                    const isOrderingThis = orderingId === product.id;

                    return (
                      <div
                        key={product.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/40 hover:bg-white hover:shadow-md transition-all p-4 flex flex-col justify-between"
                      >
                        <div>
                          {/* Header Icon & ID */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-100">
                              {getProductIcon(product.name)}
                            </div>
                            <span className="text-[11px] font-mono font-semibold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-md">
                              ID #{product.id}
                            </span>
                          </div>

                          {/* Name & Price */}
                          <h3 className="text-base font-bold text-slate-900 mt-3">{product.name}</h3>
                          <p className="text-xl font-extrabold text-indigo-600 mt-0.5">
                            {formatPrice(product.price)}
                          </p>

                          {/* Stock Progress Bar */}
                          <div className="mt-4">
                            <div className="flex items-center justify-between text-xs mb-1.5">
                              <span className="text-slate-500 font-medium">Tồn kho còn lại</span>
                              <span className={`font-bold ${textColor}`}>
                                {isOutOfStock ? 'Hết hàng' : `${product.stock} sản phẩm`}
                              </span>
                            </div>
                            <div className="w-full bg-slate-200/80 rounded-full h-2 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        </div>

                        {/* Quantity Input & Order Button */}
                        <div className="mt-5 pt-4 border-t border-slate-200/70 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`qty-${product.id}`}
                              className="text-xs font-medium text-slate-600"
                            >
                              Số lượng:
                            </label>
                            <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden">
                              <button
                                type="button"
                                disabled={isOutOfStock || qty <= 1}
                                onClick={() =>
                                  setQuantities((prev) => ({
                                    ...prev,
                                    [product.id]: Math.max(1, (prev[product.id] || 1) - 1)
                                  }))
                                }
                                className="px-2.5 py-1 text-sm font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                              >
                                −
                              </button>
                              <input
                                id={`qty-${product.id}`}
                                type="number"
                                min={isOutOfStock ? 0 : 1}
                                max={product.stock}
                                value={qty}
                                disabled={isOutOfStock}
                                onChange={(e) => {
                                  const val = parseInt(e.target.value, 10);
                                  setQuantities((prev) => ({
                                    ...prev,
                                    [product.id]: isNaN(val) ? 1 : Math.max(1, Math.min(product.stock, val))
                                  }));
                                }}
                                className="w-12 text-center text-xs font-bold text-slate-900 py-1 outline-none"
                              />
                              <button
                                type="button"
                                disabled={isOutOfStock || qty >= product.stock}
                                onClick={() =>
                                  setQuantities((prev) => ({
                                    ...prev,
                                    [product.id]: Math.min(product.stock, (prev[product.id] || 1) + 1)
                                  }))
                                }
                                className="px-2.5 py-1 text-sm font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                              >
                                +
                              </button>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isOutOfStock || isOrderingThis}
                            onClick={() => handlePlaceOrder(product)}
                            className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 text-white transition-all cursor-pointer"
                          >
                            {isOrderingThis ? (
                              <RefreshCw className="w-4 h-4 animate-spin" />
                            ) : (
                              <ShoppingCart className="w-4 h-4" />
                            )}
                            {isOutOfStock ? 'Đã hết hàng' : 'Đặt hàng (POST /orders)'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* RIGHT / SIDEBAR COLUMN (4 cols): AWS Lab Testing Panel */}
          <aside className="lg:col-span-4 space-y-5">
            {/* Panel 1: Health Check & ALB Load Balancing */}
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
              <div className="flex items-center gap-2 mb-1">
                <Activity className="w-5 h-5 text-emerald-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  Health Check &amp; Load Balancing
                </h2>
              </div>
              <p className="text-xs text-slate-500 mb-4">
                Gọi <code className="font-mono text-indigo-600 bg-indigo-50 px-1 rounded">GET /health</code> để xem ALB điều phối lưu lượng luân phiên giữa các EC2 Instances.
              </p>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={isPingingHealth}
                  onClick={() => handleHealthCheck(1)}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Ping /health
                </button>
                <button
                  type="button"
                  disabled={isPingingHealth}
                  onClick={() => handleHealthCheck(5)}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isPingingHealth ? 'animate-spin' : ''}`} />
                  Ping 5 lần liên tiếp
                </button>
              </div>

              {/* Phân bố request giữa các EC2 */}
              {Object.keys(healthStats).length > 0 && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <span>Phân bổ ALB Target</span>
                    <span>Số lượt</span>
                  </div>
                  {Object.entries(healthStats).map(([inst, count]) => (
                    <div
                      key={inst}
                      className="flex items-center justify-between text-xs bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1.5"
                    >
                      <span className="font-mono text-slate-700 truncate pr-2">{inst}</span>
                      <span className="font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-md shrink-0">
                        {count}
                      </span>
                    </div>
                  ))}
                  {lastHealthResult && (
                    <p className="text-[11px] text-slate-400 pt-1">
                      Gần nhất: <span className="font-semibold text-emerald-600">{lastHealthResult.status}</span> ({lastHealthResult.latencyMs}ms) lúc {lastHealthResult.time}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Panel 2: Auto Scaling CPU Stress Test */}
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
              <div className="flex items-center gap-2 mb-1">
                <Cpu className="w-5 h-5 text-amber-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  Auto Scaling CPU Stress Test
                </h2>
              </div>
              <p className="text-xs text-slate-500 mb-4">
                Gửi đồng thời nhiều request tới <code className="font-mono text-amber-700 bg-amber-50 px-1 rounded">GET /stress</code> để đẩy tải CPU vượt ngưỡng 60%.
              </p>

              <div className="grid grid-cols-2 gap-3 mb-4">
                <div>
                  <label htmlFor="stress-ms" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Thời gian (ms)
                  </label>
                  <input
                    id="stress-ms"
                    type="number"
                    min={500}
                    max={10000}
                    step={500}
                    value={stressDuration}
                    disabled={isStressing}
                    onChange={(e) => setStressDuration(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono font-semibold text-slate-900 focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="stress-conc" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Request song song
                  </label>
                  <input
                    id="stress-conc"
                    type="number"
                    min={1}
                    max={20}
                    value={stressConcurrency}
                    disabled={isStressing}
                    onChange={(e) => setStressConcurrency(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono font-semibold text-slate-900 focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={isStressing}
                onClick={handleStressTest}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-slate-950 shadow-sm transition-all cursor-pointer"
              >
                <Flame className={`w-4 h-4 ${isStressing ? 'animate-pulse' : ''}`} />
                {isStressing ? `Đang tạo tải CPU (${stressProgress}%)...` : 'Kích hoạt tải CPU'}
              </button>

              {/* Progress Bar khi đang stress test */}
              {isStressing && (
                <div className="mt-3">
                  <div className="w-full bg-amber-100 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-amber-500 h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.max(8, stressProgress)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Tóm tắt kết quả Stress Test */}
              {stressSummary && !isStressing && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Hoàn thành:</span>
                    <span className="font-bold text-slate-900">
                      {stressSummary.succeeded}/{stressSummary.total} requests
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Độ trễ trung bình:</span>
                    <span className="font-mono font-bold text-amber-700">{stressSummary.avgLatency} ms</span>
                  </div>
                  <div className="pt-1">
                    <span className="text-[11px] font-semibold text-slate-500 block mb-1">
                      EC2 Instances đã chịu tải:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(stressSummary.instances).map(([inst, cnt]) => (
                        <span
                          key={inst}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 font-mono text-[11px] text-slate-700"
                        >
                          {inst} <strong className="text-amber-700">×{cnt}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* ==========================================
            5. LIVE REQUEST & ARCHITECTURE LOG CONSOLE
           ========================================== */}
        <section className="bg-slate-950 text-slate-200 rounded-2xl border border-slate-800 shadow-lg overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Terminal className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-bold text-white">
                Live Request &amp; Architecture Log Console
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-800 text-slate-300 border border-slate-700">
                {logs.length} requests
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLogs([])}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Xóa log
            </button>
          </div>

          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            {logs.length === 0 ? (
              <div className="py-10 text-center text-slate-500 text-xs font-mono">
                Chưa có request nào được ghi nhận. Hãy thao tác với API để theo dõi luồng hạ tầng AWS.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400 bg-slate-900/50 sticky top-0">
                    <th className="py-2.5 px-4 font-semibold">Thời gian</th>
                    <th className="py-2.5 px-4 font-semibold">Method &amp; Path</th>
                    <th className="py-2.5 px-4 font-semibold">Status</th>
                    <th className="py-2.5 px-4 font-semibold">Nguồn (AWS Tier)</th>
                    <th className="py-2.5 px-4 font-semibold">EC2 Instance</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Độ trễ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono text-xs">
                  {logs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-900/60 transition-colors">
                      <td className="py-2.5 px-4 text-slate-400 whitespace-nowrap">{log.time}</td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block font-bold mr-2 ${
                            log.method === 'POST' ? 'text-purple-400' : 'text-sky-400'
                          }`}
                        >
                          {log.method}
                        </span>
                        <span className="text-slate-200">{log.path}</span>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            log.status >= 200 && log.status < 300
                              ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                              : log.status >= 400 && log.status < 500
                              ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                              : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                          }`}
                        >
                          {log.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-sans font-semibold ${
                            log.sourceType === 'cache'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : log.sourceType === 'reader'
                              ? 'bg-amber-500/20 text-amber-300'
                              : log.sourceType === 'writer'
                              ? 'bg-purple-500/20 text-purple-300'
                              : log.sourceType === 'ec2'
                              ? 'bg-indigo-500/20 text-indigo-300'
                              : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {log.source}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-slate-300 whitespace-nowrap">{log.instance}</td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <span
                          className={
                            log.latencyMs <= 10
                              ? 'text-emerald-400 font-bold'
                              : log.latencyMs <= 80
                              ? 'text-amber-300'
                              : 'text-rose-400'
                          }
                        >
                          {log.latencyMs} ms
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}