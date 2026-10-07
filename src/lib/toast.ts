export type ToastTone = 'success' | 'error' | 'info';

export interface ToastDetail {
  message: string;
  tone: ToastTone;
}

export function showToast(message: string, tone: ToastTone = 'success'): void {
  window.dispatchEvent(new CustomEvent<ToastDetail>('app-toast', { detail: { message, tone } }));
}
