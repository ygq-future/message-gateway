import { defineDictionary } from './types';

export const gatewayDictionary = defineDictionary({
  'zh-CN': {
    'service.name': 'Chat Gateway',
    'service.port': ':3200',
    'nav.overview': '总览',
    'nav.providers': '推送平台',
    'nav.channels': '频道别名',
    'nav.deliveries': '投递与死信',
    'nav.settings': '系统设置',
    'overview.title': '推送网关总览',
    'overview.deliveredToday': '今日已投递',
    'overview.retrying': '退避重试中',
    'overview.deadLetter': '死信队列',
    'overview.qqDailyQuota': 'QQ Bot 日配额',
    'overview.readyHint': 'QQ / Telegram 推送通道、引导绑定向导与重试队列将在 M2 切片接入。',
  },
  'en-US': {
    'service.name': 'Chat Gateway',
    'service.port': ':3200',
    'nav.overview': 'Overview',
    'nav.providers': 'Providers',
    'nav.channels': 'Channels',
    'nav.deliveries': 'Deliveries & DLQ',
    'nav.settings': 'Settings',
    'overview.title': 'Chat Gateway Overview',
    'overview.deliveredToday': 'Delivered Today',
    'overview.retrying': 'Retrying',
    'overview.deadLetter': 'Dead Letter',
    'overview.qqDailyQuota': 'QQ Bot Daily Quota',
    'overview.readyHint':
      'QQ / Telegram providers, guided binding wizard, and retry queue connect in the M2 slice.',
  },
});
