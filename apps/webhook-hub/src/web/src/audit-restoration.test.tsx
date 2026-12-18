import { describe, it, expect } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { AiRequestRedaction } from './components/AuditDetailDrawer';
import type { AuditRecord } from './api';
const redaction: AuditRecord['redaction'] = {
  totalHits: 1,
  byType: { EMAIL: 1 },
  byField: { 'sender.address': 1 },
  hits: [
    {
      field: 'sender.address',
      placeholder: '{{EMAIL_1234}}',
      type: 'EMAIL',
      start: 0,
      end: 15,
      ruleId: '1',
      ruleKey: 'email',
    },
  ],
};
function render(requested: boolean) {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
      <AiRequestRedaction requested={requested} redaction={redaction} />
    </MgUiProvider>,
  );
}
describe('audit AI request details', () => {
  it('omits the AI redaction panel for messages with no external request', () => {
    expect(render(false)).not.toContain('{{EMAIL_1234}}');
  });
  it('shows the field and token used in the AI request', () => {
    expect(render(true)).toContain('sender.address');
    expect(render(true)).toContain('{{EMAIL_1234}}');
  });
});
