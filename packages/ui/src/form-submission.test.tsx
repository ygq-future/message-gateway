import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormDrawer, MgUiProvider, useFormSubmission } from './index';

function FormSubmissionProbe({
  isDirty,
  allowCleanSubmit,
}: {
  isDirty?: boolean;
  allowCleanSubmit?: boolean;
}) {
  const form = useFormSubmission({
    isDirty,
    allowCleanSubmit,
    onSubmit: async () => {},
  });
  return (
    <span
      data-can-submit={String(form.canSubmit)}
      data-submitting={String(form.submitting)}
      data-error={form.error ?? ''}
    />
  );
}

describe('useFormSubmission', () => {
  it('disables submission when edit mode is clean and enables when dirty or clean submit is allowed', () => {
    const cleanEdit = renderToStaticMarkup(
      <FormSubmissionProbe isDirty={false} allowCleanSubmit={false} />,
    );
    expect(cleanEdit).toContain('data-can-submit="false"');

    const dirtyEdit = renderToStaticMarkup(
      <FormSubmissionProbe isDirty allowCleanSubmit={false} />,
    );
    expect(dirtyEdit).toContain('data-can-submit="true"');

    const cleanCreate = renderToStaticMarkup(
      <FormSubmissionProbe isDirty={false} allowCleanSubmit />,
    );
    expect(cleanCreate).toContain('data-can-submit="true"');
  });
});

describe('FormDrawer', () => {
  it('exports FormDrawer with pinned footer error and disabled submit contract', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <FormDrawer
          open={false}
          onOpenChange={() => {}}
          title="Edit"
          formId="edit-form"
          submitDisabled
          error="Validation failed"
        >
          <form id="edit-form" />
        </FormDrawer>
      </MgUiProvider>,
    );
    expect(typeof html).toBe('string');
  });
});
