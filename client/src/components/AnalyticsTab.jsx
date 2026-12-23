import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  Paper,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import { api } from '../api';
import { countLabel } from '../lib/plural';
import { readVisits } from '../lib/visits';

const RANGES = [7, 30, 90];
const PAGE_NAMES = {
  home: 'Home',
  course: 'Course pages',
  professor: 'Professor pages',
  professors: 'Professor list',
  search: 'Search results',
  upload: 'Upload',
  privacy: 'Privacy',
  other: 'Other',
};

export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function monthName(month) {
  const [year, m] = String(month).split('-').map(Number);
  if (!year || !m) return String(month);
  return new Date(Date.UTC(year, m - 1, 15)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const n = (value) => (value || 0).toLocaleString('en-US');

// CSV for sharing with sponsors: monthly totals, then the daily rows of the selected range.
export function reportCsv(report) {
  const cols = ['visitors', 'visits', 'pageViews', 'avgSecondsPerVisit', 'pagesPerVisit', 'newVisitors'];
  const head = 'unique visitors,visits,page views,avg seconds per visit,pages per visit,new visitors';
  const line = (label, row) => [label, ...cols.map((c) => row[c] ?? 0)].join(',');
  return [
    `month,${head}`,
    ...(report.months || []).map((m) => line(m.month, m)),
    '',
    `day,${head}`,
    ...(report.days || []).map((d) => line(d.day, d)),
  ].join('\n');
}

function download(report) {
  const blob = new Blob([reportCsv(report)], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `syllabus-searcher-usage-${report.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Stat({ label, value, hint }) {
  return (
    <Paper variant="outlined" sx={{ p: 2, flex: '1 1 150px', minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
        {label}
      </Typography>
      <Typography variant="h5" component="p" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', mt: 0.5 }}>
        {value}
      </Typography>
      {hint && (
        <Typography variant="caption" color="text.secondary">
          {hint}
        </Typography>
      )}
    </Paper>
  );
}

function TopList({ title, rows, name = (key) => key, empty }) {
  return (
    <Paper variant="outlined" sx={{ p: 2, flex: '1 1 220px', minWidth: 0 }}>
      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 500, mb: 1 }}>
        {title}
      </Typography>
      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {empty}
        </Typography>
      ) : (
        <Stack spacing={0.5}>
          {rows.slice(0, 10).map((row) => (
            <Stack key={row.key} direction="row" spacing={1} sx={{ justifyContent: 'space-between' }}>
              <Typography variant="body2" noWrap title={name(row.key)}>
                {name(row.key)}
              </Typography>
              <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                {n(row.count)}
              </Typography>
            </Stack>
          ))}
        </Stack>
      )}
    </Paper>
  );
}

export default function AnalyticsTab({ token, scope = token }) {
  const [days, setDays] = useState(30);
  // Live counts come from the shared visitor counter, read-only (the admin's browser is never counted).
  const { data: live } = useQuery({ queryKey: ['visits-live'], queryFn: () => readVisits('syllabus').catch(() => null), refetchInterval: 30000 });
  const { data, isPending, error } = useQuery({
    queryKey: ['admin-analytics', scope, days],
    queryFn: () => api.adminAnalytics(token, days),
  });

  if (isPending) return <Skeleton variant="rounded" height={220} />;
  if (error) return <Alert severity="error">{error.message}</Alert>;

  const totals = data.totals || {};
  const thisMonth = data.months?.[0];

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={days}
          onChange={(_, next) => next && setDays(next)}
          aria-label="Date range"
        >
          {RANGES.map((r) => (
            <ToggleButton key={r} value={r}>
              Last {countLabel(r, 'day')}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <Button startIcon={<DownloadIcon />} onClick={() => download(data)}>
          Download report (CSV)
        </Button>
      </Stack>

      {totals.pageViews === 0 && (
        <Alert severity="info">
          No visits counted in this range yet. Counting starts once this version is deployed; localhost, bots and
          browsers that opt out are never counted.
        </Alert>
      )}

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
        {live && (
          <>
            <Stat label="Here now" value={n(live.live)} hint="open tabs in the last minute" />
            {Number.isFinite(live.today) && <Stat label="Visitors today" value={n(live.today)} hint={`${n(live.total)} all time`} />}
          </>
        )}
        <Stat label="Page views" value={n(totals.pageViews)} hint={`${data.from} to ${data.to}`} />
        <Stat label="Visits" value={n(totals.visits)} hint="new visit after 30 idle minutes" />
        <Stat
          label="Unique visitors this month"
          value={n(thisMonth?.visitors)}
          hint={thisMonth ? monthName(thisMonth.month) : undefined}
        />
        <Stat label="Avg time per visit" value={duration(totals.avgSecondsPerVisit)} hint="time the page was on screen" />
        <Stat label="Pages per visit" value={totals.pagesPerVisit || 0} />
        <Stat label="First-time visitors" value={n(totals.newVisitors)} />
      </Box>

      <Paper variant="outlined" sx={{ overflowX: 'auto' }}>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 500, px: 2, pt: 2 }}>
          By month
        </Typography>
        <Table size="small" aria-label="Usage by month">
          <TableHead>
            <TableRow>
              <TableCell>Month</TableCell>
              <TableCell align="right">Unique visitors</TableCell>
              <TableCell align="right">Visits</TableCell>
              <TableCell align="right">Page views</TableCell>
              <TableCell align="right">Avg time per visit</TableCell>
              <TableCell align="right">Pages per visit</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(data.months || []).length === 0 && (
              <TableRow>
                <TableCell colSpan={6}>No months yet.</TableCell>
              </TableRow>
            )}
            {(data.months || []).map((m) => (
              <TableRow key={m.month}>
                <TableCell>{monthName(m.month)}</TableCell>
                <TableCell align="right">{n(m.visitors)}</TableCell>
                <TableCell align="right">{n(m.visits)}</TableCell>
                <TableCell align="right">{n(m.pageViews)}</TableCell>
                <TableCell align="right">{duration(m.avgSecondsPerVisit)}</TableCell>
                <TableCell align="right">{m.pagesPerVisit}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Paper>

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
        <TopList title="Most viewed courses" rows={data.courses || []} empty="No course views yet." />
        <TopList title="Pages" rows={data.pages || []} name={(key) => PAGE_NAMES[key] || key} empty="No page views yet." />
        <TopList title="Where visitors came from" rows={data.referrers || []} empty="No outside referrers yet." />
      </Box>
      <Typography variant="caption" color="text.secondary">
        Totals only; no data about individual visitors is stored beyond a random ID that expires after about 40 days.
        Admin pages, bots, and browsers with Do Not Track / Global Privacy Control or the /privacy opt-out are not
        counted. Admin sign-ins in this range: {n(totals.adminSignins)}.
      </Typography>
    </Stack>
  );
}
