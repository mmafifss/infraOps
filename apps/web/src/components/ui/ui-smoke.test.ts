import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyState, LoadingSkeleton, StatusBadge } from './index';

describe('UI component smoke tests', () => {
  it('renders StatusBadge with status and custom label', () => {
    const html = renderToStaticMarkup(createElement(StatusBadge, { status: 'up', label: 'Online' }));
    expect(html).toContain('online');
    expect(html).toContain('capitalize');
  });

  it('renders LoadingSkeleton rows', () => {
    const html = renderToStaticMarkup(createElement(LoadingSkeleton, { rows: 3 }));
    expect(html).toContain('animate-pulse');
  });

  it('renders EmptyState title and description', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, { title: 'Kosong', description: 'Belum ada data.' }),
    );
    expect(html).toContain('Kosong');
    expect(html).toContain('Belum ada data.');
  });
});
