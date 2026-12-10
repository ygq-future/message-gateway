import { defineDictionary } from './types';

export const collectorDictionary = defineDictionary({
  'zh-CN': {
    'service.name': 'Mail Collector',
    'service.port': ':3100',
    'nav.overview': '总览',
    'nav.accounts': '邮箱账号',
    'nav.logs': '轮询与补推',
    'nav.settings': '系统设置',
    'overview.title': '邮件采集总览',
    'overview.activeAccounts': '活跃邮箱',
    'overview.outboxPending': '待补推缓冲',
    'overview.hubStatus': 'Hub 连通状态',
    'overview.pollInterval': '默认轮询周期',
    'overview.readyHint': 'IMAP 采集核心与管理接口将在 M4 切片接入。',
  },
  'en-US': {
    'service.name': 'Mail Collector',
    'service.port': ':3100',
    'nav.overview': 'Overview',
    'nav.accounts': 'Mail Accounts',
    'nav.logs': 'Poll & Outbox',
    'nav.settings': 'Settings',
    'overview.title': 'Mail Collector Overview',
    'overview.activeAccounts': 'Active Mailboxes',
    'overview.outboxPending': 'Pending Outbox',
    'overview.hubStatus': 'Hub Connectivity',
    'overview.pollInterval': 'Poll Interval',
    'overview.readyHint': 'IMAP polling engine and admin APIs connect in the M4 slice.',
  },
});
