import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Chip, Collapse, Divider, IconButton, Link, Menu, MenuItem, Stack, Typography } from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import ReportDialog from './ReportDialog';
import SyllabusButtons from './SyllabusButtons';
import SyllabusSummary from './SyllabusSummary';
import { useSchool } from './School';
import { campusOf } from '../lib/campus';
import { formatOfferingLabel, schoolOf } from '../lib/courses';
import { rateMyProfessorsUrl, removalRequestUrl } from '../lib/links';
import { professorPath, professorSlug } from '../lib/professors';
import { hasSummary } from '../lib/summary';

const PLACEHOLDER = /^(staff|all|all instructors|all professors|tba)$/i;

// One syllabus as one row: who taught it, the section, and actions with an optional
// expandable AI summary. Reused on the Course page and in the landing preview slice.
export default function OfferingRow({ offering: o, courseCode, courseDisplay, defaultOpen = false }) {
  const { school } = useSchool();
  const schoolKey = school?.key || schoolOf(courseCode);
  const [open, setOpen] = useState(defaultOpen);
  const [menu, setMenu] = useState(null);
  const [reporting, setReporting] = useState(false);
  const summarized = hasSummary(o.summary?.summary);
  const instructors = o.instructors || [];
  const people = instructors.filter((name) => !PLACEHOLDER.test(name));
  const removalUrl = removalRequestUrl({
    code: courseCode,
    display: courseDisplay,
    termLabel: o.termLabel,
    section: o.section,
    instructors,
    fileId: o.fileId,
    id: o.id,
  });
  const details = [`Section ${o.section}`, o.source === 'upload' && 'Student upload'].filter(Boolean).join(' · ');
  const campus = campusOf(o, courseCode);

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        flexWrap: 'wrap',
        px: { xs: 2, sm: 2.5 },
        py: 2,
        transition: 'background-color 160ms ease',
        '&:hover': { bgcolor: 'surface.hover' },
      }}
    >
      <Box sx={{ flex: '1 1 0', minWidth: { xs: '100%', sm: 220 } }}>
        {o.topic?.trim() && (
          <Typography variant="subtitle2" color="primary" sx={{ mb: 0.35 }}>
            {formatOfferingLabel(courseDisplay, o.termLabel, o.topic)}
          </Typography>
        )}
        <Typography sx={{ fontWeight: 600, fontSize: '1.02rem' }}>
          {instructors.map((name, i) => (
            <span key={`${name}-${i}`}>
              {i > 0 && '; '}
              {PLACEHOLDER.test(name) ? (
                name
              ) : (
                <Link component={RouterLink} to={professorPath(professorSlug(name), schoolKey)} color="inherit">
                  {name}
                </Link>
              )}
            </span>
          ))}
        </Typography>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap', mt: 0.25 }}>
          <Typography variant="body2" color="text.secondary">
            {details}
          </Typography>
          {campus && <Chip size="small" variant="outlined" label={campus} />}
        </Stack>
      </Box>
      <Stack direction="row" sx={{ gap: { xs: 0.5, sm: 1 }, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
        {summarized && (
          <Button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          >
            Summary
          </Button>
        )}
        <SyllabusButtons offering={o} />
        <IconButton aria-label="More options" aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget)}>
          <MoreVertIcon />
        </IconButton>
        <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
          {people.map((name) => (
            <MenuItem
              key={name}
              component="a"
              href={rateMyProfessorsUrl(name, schoolKey)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMenu(null)}
            >
              {name} on Rate My Professors
              <OpenInNewIcon sx={{ fontSize: 15, ml: 1, color: 'text.secondary' }} aria-hidden />
            </MenuItem>
          ))}
          <MenuItem
            onClick={() => {
              setMenu(null);
              setReporting(true);
            }}
          >
            Report a problem
          </MenuItem>
          <MenuItem component="a" href={removalUrl} onClick={() => setMenu(null)}>
            I&apos;m the instructor: request removal
          </MenuItem>
        </Menu>
        <ReportDialog
          open={reporting}
          onClose={() => setReporting(false)}
          courseCode={courseCode}
          courseDisplay={courseDisplay}
          offering={o}
        />
      </Stack>
      {summarized && (
        <Collapse in={open} unmountOnExit sx={{ flexBasis: '100%' }}>
          <Divider sx={{ my: 2 }} />
          <SyllabusSummary record={o.summary} />
        </Collapse>
      )}
    </Box>
  );
}
