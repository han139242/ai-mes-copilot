// Stage2 与独立课程部署共享生产功能。显式设置为 false 可关闭运营扩展。
export const operationsEnabled =
  (import.meta.env.VITE_OPERATIONS_ENABLED ?? import.meta.env.VITE_COURSE_DEMO) === 'true';
