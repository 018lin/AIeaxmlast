// 独立文件而不是内联脚本：CSP 限定 script-src 'self' 后，内联 <script> 会被浏览器拒绝执行。
// 需要登录的页面在 auth.js 之后引入本文件即可。
(function () {
  if (window.AppAuth && typeof window.AppAuth.requireAuth === "function") {
    window.AppAuth.requireAuth();
  }
})();
