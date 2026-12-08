import React from 'react';
import { cleanTransientCache, cleanAllStorageExceptAccount } from '../utils/safeStorage';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * Bọc toàn bộ ứng dụng để một lỗi render bất ngờ ở BẤT KỲ component con nào
 * không làm sập toàn bộ cây React thành TRANG TRẮNG.
 * Hỗ trợ tự động giải phóng bộ nhớ khi trình duyệt bị tràn dung lượng (QuotaExceededError).
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    // Nếu gặp lỗi do tràn dung lượng localStorage, tự động dọn dẹp các cache hóa đơn chi tiết
    if (error?.message && (error.message.includes('QuotaExceeded') || error.message.includes('Storage') || error.message.includes('quota'))) {
      try {
        cleanTransientCache();
      } catch {}
    }
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary] Lỗi render không mong muốn:', error, info.componentStack);
    if (error?.message && (error.message.includes('QuotaExceeded') || error.message.includes('Storage') || error.message.includes('quota'))) {
      try {
        cleanTransientCache();
      } catch {}
    }
  }

  private handleRetry = () => {
    try {
      cleanTransientCache();
    } catch {}
    this.setState({ hasError: false, error: null });
  };

  private handleCleanAndReload = () => {
    try {
      cleanAllStorageExceptAccount();
    } catch {}
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      const isStorageError = Boolean(
        this.state.error?.message && (
          this.state.error.message.includes('QuotaExceeded') ||
          this.state.error.message.includes('Storage') ||
          this.state.error.message.includes('quota')
        )
      );

      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 16,
            padding: 24,
            textAlign: 'center',
            fontFamily: 'inherit'
          }}
        >
          <h2 style={{ margin: 0, color: '#b91c1c' }}>
            {isStorageError ? 'Bộ nhớ đệm trình duyệt bị đầy' : 'Đã xảy ra lỗi hiển thị'}
          </h2>
          <p style={{ maxWidth: 480, color: '#4b5563', margin: 0 }}>
            {isStorageError
              ? 'Dung lượng lưu trữ cục bộ (localStorage) của trình duyệt đã đạt giới hạn do lưu nhiều chi tiết hóa đơn. Vui lòng bấm nút bên dưới để giải phóng bộ nhớ đệm và tiếp tục sử dụng.'
              : 'Một phần giao diện gặp lỗi bất ngờ. Bạn có thể thử lại mà không mất dữ liệu đã tải, hoặc tải lại toàn bộ trang nếu vẫn còn lỗi.'}
          </p>
          {this.state.error?.message && (
            <pre
              style={{
                maxWidth: 640,
                overflow: 'auto',
                background: '#f3f4f6',
                padding: 12,
                borderRadius: 8,
                fontSize: 12,
                color: '#6b7280',
                textAlign: 'left'
              }}
            >
              {this.state.error.message}
            </pre>
          )}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'center' }}>
            {isStorageError ? (
              <button
                onClick={this.handleCleanAndReload}
                style={{
                  padding: '8px 18px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#059669',
                  color: '#fff',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Dọn sạch bộ nhớ đệm & Khôi phục ngay
              </button>
            ) : null}
            <button
              onClick={this.handleRetry}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: 'none',
                background: '#2563eb',
                color: '#fff',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Thử lại
            </button>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: '1px solid #d1d5db',
                background: '#fff',
                color: '#374151',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Tải lại trang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
