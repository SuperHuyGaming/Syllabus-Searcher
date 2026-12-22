import { Link as RouterLink, useInRouterContext } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Box, Chip, Stack, Typography } from '@mui/material';
import { api } from '../api';
import { POLICIES, summaryCredit } from '../lib/summary';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { useSchool } from './School';
import { RADIUS } from '../theme';
import GradingMix, { isGradingRedundant } from './GradingMix';
import ShortText from './ShortText';

// The AI summary of one syllabus, shown under its card on the course page.
// `record` is { summary, provider, generatedAt, editedAt } from the API.
// The course rollup uses it too, as { rollup, provider, generatedAt, fileIds },
// with the overview shown above it rather than inside.
// `hideBackground` drops the AI's guess at prerequisites where the catalog's own list is shown;
// `hideGradingMix` drops the bar when the page already shows it above.
export default function SyllabusSummary({ record, hideOverview = false, hideBackground = false, hideGradingMix = false }) {
  const s = record.summary || record.rollup;
  const policies = POLICIES.filter(({ field }) => s.policies?.[field]);

  return (
    <Box sx={{ display: 'grid', gap: 1.75 }} data-testid={record.rollup ? 'course-rollup-details' : 'syllabus-summary'}>
      {s.overview && !hideOverview && <ShortText text={s.overview} sentences={4} />}
      <Part title={record.rollup ? 'Common topics' : 'Topics'} items={s.topics} chips />
      <Part title="Languages and tools" items={s.tools} chips />
      {s.grading?.length > 0 && (
        <Part title="Grading">
          {!hideGradingMix && <GradingMix grading={s.grading} />}
          {(hideGradingMix || !isGradingRedundant(s.grading)) && (
            <Box
              sx={{
                mt: 1,
                overflowX: 'auto',
                border: 1,
                borderColor: 'surface.cardBorder',
                borderRadius: `${RADIUS.sm}px`,
                bgcolor: 'background.paper',
              }}
            >
              <Box
                component="table"
                sx={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: '0.9rem',
                  '& td': { py: 0.75, px: 1.5, borderBottom: 1, borderColor: 'divider', verticalAlign: 'top' },
                  '& tr:last-child td': { borderBottom: 0 },
                  '& td:last-child': { textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
                }}
              >
                <tbody>
                  {s.grading.map((row, i) => (
                    <tr key={`${row.item}-${i}`}>
                      <td>{row.item}</td>
                      <td>
                        <strong>{row.weight}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Box>
            </Box>
          )}
        </Part>
      )}
      <Part title="Workload" items={s.workload} />
      <Part title="Textbooks" items={s.textbooks} />
      <Part title="How professors differ" items={s.differences} />
      {s.prerequisites && !hideBackground && <Part title="Background">{s.prerequisites}</Part>}
      {policies.length > 0 && (
        <Part title="Policies">
          <Stack spacing={0.5}>
            {policies.map(({ field, label }) => (
              <Typography key={field} variant="body2">
                <strong>{label}:</strong> {s.policies[field]}
              </Typography>
            ))}
          </Stack>
        </Part>
      )}
      <Typography variant="caption" color="text.secondary">
        {summaryCredit(record)}. It can miss or get things wrong, so check the syllabus itself.
      </Typography>
    </Box>
  );
}

const spelling = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();

// A topic links to its page only when it has one: the API lists topics that at least 3 courses
// share. Until that list arrives (or if it can't), topics are plain chips.
function TopicChips({ items }) {
  const schoolKey = useSchool()?.school?.key || DEFAULT_SCHOOL;
  const schoolQuery = schoolKey !== DEFAULT_SCHOOL ? `?school=${encodeURIComponent(schoolKey)}` : '';
  const { data } = useQuery({ queryKey: ['topics', schoolKey], queryFn: () => api.topics(schoolKey) });
  const pages = new Map((data?.topics || []).flatMap(({ tag, also = [] }) => [tag, ...also].map((name) => [spelling(name), tag])));
  return items.map((item, i) => {
    const tag = pages.get(spelling(item));
    const link = tag && {
      component: RouterLink,
      to: `/topics/${encodeURIComponent(tag)}${schoolQuery}`,
      clickable: true,
      sx: { '&:hover': { bgcolor: 'surface.soft', borderColor: 'primary.main' } },
    };
    return <Chip key={`${item}-${i}`} size="small" variant="outlined" label={item} {...link} />;
  });
}

function Part({ title, items, chips, children }) {
  const inRouter = useInRouterContext();
  if (!children && !items?.length) return null;
  return (
    <Box>
      <Typography variant="subtitle2" component="h3" sx={{ color: 'text.secondary', fontWeight: 600, mb: 0.6 }}>
        {title}
      </Typography>
      {children && (typeof children === 'string' ? <Typography variant="body2">{children}</Typography> : children)}
      {items?.length > 0 &&
        (chips ? (
          <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.6, mt: 0.25 }}>
            {inRouter ? (
              <TopicChips items={items} />
            ) : (
              items.map((item, i) => <Chip key={`${item}-${i}`} size="small" variant="outlined" label={item} />)
            )}
          </Stack>
        ) : (
          <Box component="ul" sx={{ m: 0, pl: 2.5, '& li': { mb: 0.25 } }}>
            {items.map((item, i) => (
              <Typography component="li" variant="body2" key={`${item}-${i}`}>
                {item}
              </Typography>
            ))}
          </Box>
        ))}
    </Box>
  );
}
