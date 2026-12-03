/*
 * 版权所有 (c) 智能调光台灯 MES 项目组 2026
 * 本项目为课程实训作品，版权说明按 CodeArts 文件头注释规范补充。
 */
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

// vite.config.js 是开发服务器和生产打包的配置文件。
// mode 通常是 development 或 production，不同模式可以读取不同的 .env 文件。
export default defineConfig(({ mode }) => {
  // 读取环境变量，例如 VITE_API_PROXY_TARGET；不把后端地址写死在多个业务文件里。
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:8088';

  return {
    // 让 Vite 能识别并编译 .vue 单文件组件。
    plugins: [vue()],
    resolve: {
      alias: {
        // 将 @ 映射到 src，例如 @/pages/login/index.vue 等价于 src/pages/login/index.vue。
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      // 监听所有本机网络地址，方便本机、局域网或小程序联调访问。
      host: '0.0.0.0',
      // npm run dev 后，PC 前端默认运行在 5173 端口。
      port: 5173,
      watch: {
        // 编辑器保存文件时会先在源目录下生成临时目录，Vite 监听到会报 EBUSY 并退出，
        // 这里把临时目录排除掉，避免开发服务器被编辑器写入动作打断。
        ignored: ['**/.*.tmpdir/**', '**/*.tmp'],
      },
      proxy: {
        // 只为实时生产通道升级 WebSocket，保留浏览器 Host 以供后端校验同源。
        '^/api/dashboard/course-live(?:\\?|$)': {
          target: apiTarget,
          ws: true,
          changeOrigin: false,
        },
        // 浏览器请求 /api/** 时，由 Vite 开发服务器转发到 Spring Boot 后端。
        // 例如 /api/auth/login 会转发为 http://localhost:8088/api/auth/login。
        '/api': {
          target: apiTarget,
          // 修改代理请求中的 Host，避免后端因为来源主机不同而拒绝请求。
          changeOrigin: true,
        },
        // 本机 Dify 匿名 WebApp API 代理，让 MES 内嵌的 Dify 可视化编排页免二次登录直连真实 Dify 引擎。
        '^/dify-api/(?:passport|workflows/run)$': {
          target: env.VITE_DIFY_API_PROXY_TARGET || 'http://127.0.0.1:8297',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/dify-api/, '/api'),
          headers: {
            Origin: 'http://dify.localhost:8296',
            Referer: 'http://dify.localhost:8296/',
          },
          bypass(request) {
            const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
            const method = request.url === '/dify-api/passport' ? 'GET' : 'POST';
            if (!loopback || request.socket.localPort !== 5181 || request.method !== method) return false;
          },
          configure(proxy) {
            proxy.on('proxyReq', (request) => {
              request.removeHeader('cookie');
              request.removeHeader('authorization');
            });
            proxy.on('proxyRes', (response) => {
              delete response.headers['set-cookie'];
            });
          },
        },
      },
    },
    build: {
      // 单个打包文件超过 800KB 时给出警告，提醒后续按页面拆包优化。
      chunkSizeWarningLimit: 800,
    },
  };
});
