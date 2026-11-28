// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../../app/test-providers';
import { AnswerCard } from './AnswerCard';
import { IDLE_ANSWER } from './use-live-ask';

afterEach(() => {
  cleanup();
});

const renderCard = (extra: Partial<typeof IDLE_ANSWER>) =>
  render(
    <Providers>
      <AnswerCard answer={{ ...IDLE_ANSWER, ...extra }} />
    </Providers>,
  );

describe('AnswerCard', () => {
  it('draws nothing without an answer', () => {
    renderCard({});
    expect(screen.queryByTestId('answer-card')).toBeNull();
  });

  it('shows the heading and a scrollable, selectable text of at most 160 px', () => {
    renderCard({ text: 'Line one\nLine two' });
    expect(screen.getByRole('heading', { name: 'Answer' })).toBeInTheDocument();
    const text = screen.getByRole('region', { name: 'Live answer' });
    expect(text).toHaveTextContent('Line one');
    expect(text.className).toContain('max-h-[160px]');
    expect(text.className).toContain('select-text');
    expect(text).toHaveAttribute('tabindex', '0');
    expect(screen.queryByText('Searched the web')).toBeNull();
  });

  it('marks an answer that used the web, without an emoji', () => {
    renderCard({ text: 'Found it.', usedWeb: true });
    expect(screen.getByText('Searched the web').textContent).toBe('Searched the web');
  });
});
