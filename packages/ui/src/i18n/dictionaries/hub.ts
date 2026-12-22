import { hubAiEnUs, hubAiZhCn } from './hub-ai';
import { hubBackupEnUs, hubBackupZhCn } from './hub-backup';
import { hubNotificationsEnUs, hubNotificationsZhCn } from './hub-notifications';
import { hubOpsEnUs, hubOpsZhCn } from './hub-ops';
import { hubRedactionEnUs, hubRedactionZhCn } from './hub-redaction';
import { hubRoutingEnUs, hubRoutingZhCn } from './hub-routing';
import { hubSourcesEnUs, hubSourcesZhCn } from './hub-sources';
import { defineDictionary } from './types';

export const hubDictionary = defineDictionary({
  'zh-CN': {
    'service.name': 'Message Gateway',
    'nav.sources': '我的消息源',
    'nav.redaction': '隐私脱敏',
    'nav.ai': 'AI 设置',
    'nav.routing': '通知规则',
    'nav.dryRun': 'Dry-Run 模拟台',
    'nav.audits': '消息记录',
    'nav.settings': '系统设置',

    // Overview
    'overview.aiMasterSwitch': '全局 AI 总开关',
    'overview.aiSwitchOn': 'AI 已启用',
    'overview.aiSwitchOff': 'AI 已停用',
    ...hubSourcesZhCn,
    ...hubRedactionZhCn,
    ...hubAiZhCn,
    ...hubRoutingZhCn,
    ...hubOpsZhCn,
    ...hubBackupZhCn,
    ...hubNotificationsZhCn,
  },
  'en-US': {
    'service.name': 'Message Gateway',
    'nav.sources': 'My sources',
    'nav.redaction': 'Redaction',
    'nav.ai': 'AI Settings',
    'nav.routing': 'Notifications',
    'nav.dryRun': 'Dry-Run',
    'nav.audits': 'Messages',
    'nav.settings': 'Settings',

    // Overview
    'overview.aiMasterSwitch': 'Global AI Switch',
    'overview.aiSwitchOn': 'AI enabled',
    'overview.aiSwitchOff': 'AI disabled',
    ...hubSourcesEnUs,
    ...hubRedactionEnUs,
    ...hubAiEnUs,
    ...hubRoutingEnUs,
    ...hubOpsEnUs,
    ...hubBackupEnUs,
    ...hubNotificationsEnUs,
  },
});
