import { Box, Typography } from '@mui/material';
import { GRADING_COLORS } from '../theme';

const KIND_ORDER = ['exam', 'project', 'homework', 'quiz', 'paper', 'lab', 'participation', 'other'];

const KIND_LABELS = {
  exam: 'Exams',
  project: 'Projects',
  homework: 'Homework',
  quiz: 'Quizzes',
  paper: 'Papers',
  lab: 'Labs',
  participation: 'Participation',
  other: 'Other',
};

const UNLISTED_SX = {
  backgroundColor: 'action.disabledBackground',
  backgroundImage:
    'repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(128, 124, 114, 0.28) 3px, rgba(128, 124, 114, 0.28) 6px)',
};

export function classifyKind(item = '') {
  const s = String(item);
  if (/\b(exam|examination|mid[- ]?term|final|test)s?\b/i.test(s)) return 'exam';
  if (/\b(project|capstone|presentation|demo)s?\b/i.test(s)) return 'project';
  if (/\b(homework|hw|assignment|problem\s*set|pset)s?\b/i.test(s)) return 'homework';
  if (/\b(quiz|quizzes)\b/i.test(s)) return 'quiz';
  if (/\b(paper|essay|report|writing|journal)s?\b/i.test(s)) return 'paper';
  if (/\b(lab|laboratory|recitation|studio)s?\b/i.test(s)) return 'lab';
  if (/\b(participation|attendance|discussion|effort)\b/i.test(s)) return 'participation';
  return 'other';
}

// Parses "40%" -> 40 or "30-40%" -> 35; returns null when no percentage is present.
export function parsePercent(weight) {
  const text = String(weight || '');
  const range = text.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*%/);
  if (range) return (Number(range[1]) + Number(range[2])) / 2;
  const single = text.match(/(\d+(?:\.\d+)?)\s*%/);
  if (single) return Number(single[1]);
  return null;
}

const formatPct = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;

export function buildGradingMix(grading) {
  if (!grading?.length) return null;

  const totals = new Map();
  for (const row of grading) {
    const pct = parsePercent(row.weight);
    if (pct === null || pct <= 0) continue;
    const kind = classifyKind(row.item);
    totals.set(kind, (totals.get(kind) ?? 0) + pct);
  }

  const mix = [...totals]
    .map(([kind, weight]) => ({
      kind,
      label: KIND_LABELS[kind] ?? kind,
      weight: Math.round(weight * 10) / 10,
    }))
    .sort((a, b) => b.weight - a.weight || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));

  const total = Math.round(mix.reduce((sum, m) => sum + m.weight, 0) * 10) / 10;
  if (mix.length === 0 || total <= 0) return null;

  const scale = Math.max(100, total);
  const remaining = total < 100 ? Math.round((100 - total) * 10) / 10 : 0;
  const segments = (remaining > 0 ? [...mix, { kind: 'unlisted', label: 'Not listed', weight: remaining }] : mix).map(
    (item) => ({
      ...item,
      barPct: Math.round((item.weight / scale) * 1000) / 10,
    })
  );

  return { mix, total, scale, segments };
}

// True when every row in the breakdown table repeats the legend labels and exact percentages.
export function isGradingRedundant(grading) {
  const result = buildGradingMix(grading);
  if (!result || grading.length !== result.mix.length) return false;
  return grading.every((row) => {
    const pct = parsePercent(row.weight);
    if (pct === null || pct <= 0) return false;
    const kind = classifyKind(row.item);
    const entry = result.mix.find((m) => m.kind === kind);
    if (!entry) return false;
    return (
      String(row.item || '').trim().toLowerCase() === entry.label.toLowerCase() &&
      String(row.weight || '').trim() === formatPct(entry.weight)
    );
  });
}

// Stacked grading-mix bar sized against 100% (or total when > 100%) and legend.
export default function GradingMix({ grading }) {
  const result = buildGradingMix(grading);
  if (!result) return null;

  const { segments } = result;
  const summary = segments.map((m) => `${m.label} ${formatPct(m.weight)}`).join(', ');

  return (
    <Box sx={{ display: 'grid', gap: 0.75, my: 0.5 }} data-testid="grading-mix">
      <Box
        role="img"
        aria-label={`Grading: ${summary}`}
        sx={{ display: 'flex', gap: '2px', height: 8, width: '100%', borderRadius: 999, overflow: 'hidden' }}
      >
        {segments.map((m) => (
          <Box
            key={m.kind}
            component="span"
            data-kind={m.kind}
            title={`${m.label} ${formatPct(m.weight)}`}
            sx={{
              display: 'block',
              minWidth: 3,
              flexBasis: `${m.barPct}%`,
              flexGrow: 0,
              flexShrink: 1,
              ...(m.kind === 'unlisted' ? UNLISTED_SX : { bgcolor: GRADING_COLORS[m.kind] || GRADING_COLORS.other }),
            }}
          />
        ))}
      </Box>
      <Box
        component="ul"
        aria-hidden="true"
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.25rem 1rem',
          fontSize: '0.84rem',
          color: 'text.secondary',
        }}
      >
        {segments.map((m) => (
          <Box component="li" key={m.kind} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
            <Box
              component="span"
              sx={{
                display: 'inline-block',
                width: 9,
                height: 9,
                borderRadius: '50%',
                flexShrink: 0,
                ...(m.kind === 'unlisted' ? UNLISTED_SX : { bgcolor: GRADING_COLORS[m.kind] || GRADING_COLORS.other }),
              }}
            />
            <span>{m.label}</span>
            <Typography
              component="strong"
              sx={{ fontSize: 'inherit', fontWeight: 600, color: 'text.primary', fontVariantNumeric: 'tabular-nums' }}
            >
              {formatPct(m.weight)}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
