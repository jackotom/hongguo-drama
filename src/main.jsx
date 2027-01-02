// 红果短剧 9.4 正式发行：界面入口；发行记录与验证范围见 docs/release-9.4.md。
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import './index.css';
import { initializePosterSize } from './theme';

import { initializeLanguage } from './i18n';

initializePosterSize();


let mounted = false;
function mountApp() {
  if (mounted) return;
  mounted = true;
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

initializeLanguage().catch(() => {}).finally(mountApp);

