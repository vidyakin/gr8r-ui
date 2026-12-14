import type { Locale } from '../i18n';

export interface StoryItem {
  id: string;
  file: string;
  title: string;
}

export const STORIES: readonly StoryItem[] = [
  { id: 'chestny-znak', file: 'story-14-chestny-znak.webp', title: '«Честный ЗНАК» прямо из ERP' },
  { id: 'telephony', file: 'story-13-telephony.webp', title: 'Телефония в CRM и локальный ИИ' },
  { id: 'all-in-one', file: 'story-11-all-in-one.webp', title: 'Всё производство в одной системе' },
  { id: 'pnl-abc', file: 'story-01-pnl-abc.webp', title: 'P&L и ABC-анализ прибыли' },
  { id: '1c-sync', file: 'story-02-1c-sync.webp', title: 'Синхронизация с 1С без ручных выгрузок' },
  { id: 'ai-widget', file: 'story-03-ai-widget.webp', title: 'ИИ-виджет для сайта и заявок' },
  { id: 'chats-translate', file: 'story-04-chats-translate.webp', title: 'Чаты с клиентами и автоперевод' },
  { id: 'warehouse-bins', file: 'story-07-warehouse-bins.webp', title: 'Адресное хранение на складе' },
  { id: 'barcodes-labels', file: 'story-09-barcodes-labels.webp', title: 'Штрихкоды и ценники прямо из приёмки' },
  { id: 'supplier-portal', file: 'story-08-supplier-portal.webp', title: 'Портал поставщиков' },
  { id: 'access-control', file: 'story-05-access-control.webp', title: 'Гибкие права доступа' },
  { id: 'security-2fa', file: 'story-06-security-2fa.webp', title: 'Безопасность и 2FA' },
  { id: 'rest-api', file: 'story-10-rest-api-webhooks.webp', title: 'REST API и вебхуки' },
  { id: 'kz-pack', file: 'story-12a-kz-pack.webp', title: 'Локализация для Казахстана' },
  { id: 'ae-pack', file: 'story-12b-ae-pack.webp', title: 'Локализация для ОАЭ' },
];

export const STORIES_COPY: Record<Locale, {
  label: string;
  openAria: string;
  hideAria: string;
  prevAria: string;
  nextAria: string;
  closeAria: string;
  pauseAria: string;
  playAria: string;
}> = {
  ru: {
    label: 'Сторис',
    openAria: 'Открыть сторис FutureERP',
    hideAria: 'Свернуть сторис',
    prevAria: 'Предыдущая карточка',
    nextAria: 'Следующая карточка',
    closeAria: 'Закрыть галерею',
    pauseAria: 'Пауза',
    playAria: 'Продолжить',
  },
  en: {
    label: 'Stories',
    openAria: 'Open FutureERP stories',
    hideAria: 'Minimize stories',
    prevAria: 'Previous story',
    nextAria: 'Next story',
    closeAria: 'Close gallery',
    pauseAria: 'Pause',
    playAria: 'Resume',
  },
  es: {
    label: 'Historias',
    openAria: 'Abrir historias de FutureERP',
    hideAria: 'Minimizar historias',
    prevAria: 'Historia anterior',
    nextAria: 'Siguiente historia',
    closeAria: 'Cerrar galería',
    pauseAria: 'Pausa',
    playAria: 'Reanudar',
  },
};
