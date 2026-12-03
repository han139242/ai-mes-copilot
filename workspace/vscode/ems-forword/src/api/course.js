import request from '@/api/request';
import { getToken } from '@/utils/auth';

export function getCourseShiftOptions() {
  return request.get('/api/dashboard/course-rmi-options', { suppressErrorMessage: true });
}

export function getCourseShift(params) {
  return request.get('/api/dashboard/course-rmi', { params, suppressErrorMessage: true });
}

export function getCourseShopfloor() {
  return request.get('/api/dashboard/course-shopfloor', { suppressErrorMessage: true });
}

export function getCourseTrace(lotNo, method, signal) {
  return request.get(`/api/trace/product-lot/${encodeURIComponent(lotNo)}/course-${method}`, {
    signal,
    suppressErrorMessage: true,
  });
}

export function getCoursePendingReport() {
  return request.get('/api/mfg/work-report/page', {
    params: { current: 1, size: 1, auditStatus: 'SUBMITTED' },
    suppressErrorMessage: true,
  });
}

export async function createCourseLiveTicket(signal) {
  const token = getToken();
  if (!token) return null;
  const response = await fetch('/api/dashboard/course-live-ticket', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error('实时通道暂不可用');
  const body = await response.json();
  if (body.code !== 200 || !body.data?.ticket) throw new Error('未取得实时连接凭据');
  return body.data.ticket;
}
