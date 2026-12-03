import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import GradingMix, { buildGradingMix, isGradingRedundant } from './GradingMix';

globalThis.React = React;

afterEach(() => {
  cleanup();
});

describe('GradingMix', () => {
  test('sizes segments against 100% and adds Not listed when total is under 100%', () => {
    const grading = [{ item: 'Projects', weight: '40%' }];
    const built = buildGradingMix(grading);
    expect(built.scale).toBe(100);
    expect(built.segments).toEqual([
      { kind: 'project', label: 'Projects', weight: 40, barPct: 40 },
      { kind: 'unlisted', label: 'Not listed', weight: 60, barPct: 60 },
    ]);

    render(<GradingMix grading={grading} />);
    const bar = screen.getByRole('img', { name: 'Grading: Projects 40%, Not listed 60%' });
    const segments = bar.querySelectorAll('span');
    expect(segments).toHaveLength(2);
    expect(segments[0]).toHaveAttribute('data-kind', 'project');
    expect(segments[0]).toHaveStyle({ flexBasis: '40%' });
    expect(segments[1]).toHaveAttribute('data-kind', 'unlisted');
    expect(segments[1]).toHaveStyle({ flexBasis: '60%' });
    expect(screen.getByText('Not listed', { exact: false })).toBeInTheDocument();
  });

  test('scales segments to the total when listed weights exceed 100%', () => {
    const grading = [
      { item: 'Exams', weight: '60%' },
      { item: 'Projects', weight: '60%' },
    ];
    const built = buildGradingMix(grading);
    expect(built.total).toBe(120);
    expect(built.scale).toBe(120);
    expect(built.segments).toEqual([
      { kind: 'exam', label: 'Exams', weight: 60, barPct: 50 },
      { kind: 'project', label: 'Projects', weight: 60, barPct: 50 },
    ]);

    render(<GradingMix grading={grading} />);
    const bar = screen.getByRole('img', { name: 'Grading: Exams 60%, Projects 60%' });
    const segments = bar.querySelectorAll('span');
    expect(segments).toHaveLength(2);
    expect(segments[0]).toHaveStyle({ flexBasis: '50%' });
    expect(segments[1]).toHaveStyle({ flexBasis: '50%' });
    expect(screen.queryByText('Not listed')).not.toBeInTheDocument();
  });

  test('detects when a grading table only repeats the legend', () => {
    expect(isGradingRedundant([{ item: 'Projects', weight: '40%' }])).toBe(true);
    expect(
      isGradingRedundant([
        { item: 'Exams', weight: '50%' },
        { item: 'Projects', weight: '50%' },
      ])
    ).toBe(true);
    expect(
      isGradingRedundant([
        { item: 'Midterm', weight: '30%' },
        { item: 'Final Exam', weight: '40%' },
      ])
    ).toBe(false);
    expect(isGradingRedundant([{ item: 'Projects', weight: '30-40%' }])).toBe(false);
  });
});
