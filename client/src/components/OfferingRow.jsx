import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Chip, Collapse, Divider, IconButton, Link, Menu, MenuItem, Stack, Typography } from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import ReportDialog from './ReportDialog';
import SyllabusButtons from './SyllabusButtons';
import SyllabusSummary from './SyllabusSummary';
import { syllabusUrl } from '../api';
import { useSchool } from './School';
import { campusOf } from '../lib/campus';
import { formatOfferingLabel, schoolOf } from '../lib/courses';
import { rateMyProfessorsUrl, removalRequestUrl } from '../lib/links';
import { professorPath, professorSlug } from '../lib/professors';
import { hasSummary } from '../lib/summary';

const PLACEHOLDER = /^(staff|all|all instructors|all professors|tba)$/i;

// One syllabus as one row: who taught it, the section, and actions with an optional
// expandable AI summary. Reused on the Course page and in the landing preview slice.
export default function OfferingRow({ offering: o, courseCode, courseDisplay, defaultOpen = false, hideBackground = false, onPreview }) {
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
  const details = [/^all$/i.test(o.section) ? 'All sections' : `Section ${o.section}`, o.source === 'upload' && 'Student upload'].filter(Boolean).join(' · ');
  const campus = campusOf(o, courseCode);

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: { xs: 1, sm: 2 },
        flexWrap: 'wrap',
        px: { xs: 2, sm: 2.5 },
        py: { xs: 1.5, sm: 2 },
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
                <Link component={RouterLink} to={professorPath(professorSlug(name), schoolKey)} underline="always" sx={{ textDecorationColor: 'currentColor', textUnderlineOffset: '3px', textDecorationThickness: '1px' }}>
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
      <Stack
        direction="row"
        sx={{
          gap: { xs: 0.5, sm: 1 },
          alignItems: 'center',
          flexWrap: 'wrap',
          width: { xs: '100%', sm: 'auto' },
          flexShrink: 0,
        }}
      >
        {summarized && (
          <Button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            sx={{
              order: { xs: 1, sm: 0 },
              minHeight: { xs: 44, sm: 40 },
              px: { xs: 1.25, sm: 2 },
              minWidth: 0,
              whiteSpace: 'nowrap',
              '& .MuiButton-endIcon': { ml: { xs: 0.5, sm: 1 }, mr: { xs: -0.25, sm: -0.5 } },
            }}
          >
            Summary
          </Button>
        )}
        <SyllabusButtons
          offering={o}
          hidePdfOnMobile
          onPreview={onPreview ? (info) => onPreview({ ...info, offering: o }) : undefined}
        />
        <IconButton
          aria-label="More options"
          aria-haspopup="menu"
          onClick={(e) => setMenu(e.currentTarget)}
          sx={{
            order: { xs: 2, sm: 0 },
            ml: { xs: 'auto', sm: 0 },
            width: { xs: 44, sm: 40 },
            height: { xs: 44, sm: 40 },
          }}
        >
          <MoreVertIcon />
        </IconButton>
        <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
          {o.pdfFileId && (
            <MenuItem
              component="a"
              href={syllabusUrl(o.pdfFileId)}
              target="_blank"
              rel="noopener"
              onClick={() => setMenu(null)}
              sx={{ display: { xs: 'flex', sm: 'none' }, minHeight: 44 }}
            >
              <PictureAsPdfIcon fontSize="small" sx={{ mr: 1.25, color: 'text.secondary' }} aria-hidden />
              Download as PDF
            </MenuItem>
          )}
          {people.map((name) => (
            <MenuItem
              key={name}
              component="a"
              href={rateMyProfessorsUrl(name, schoolKey)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMenu(null)}
              sx={{ minHeight: { xs: 44, sm: 'auto' } }}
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
            sx={{ minHeight: { xs: 44, sm: 'auto' } }}
          >
            Report a problem
          </MenuItem>
          <MenuItem component="a" href={removalUrl} onClick={() => setMenu(null)} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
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
          <Divider sx={{ my: { xs: 1.5, sm: 2 } }} />
          <SyllabusSummary record={o.summary} hideBackground={hideBackground} />
        </Collapse>
      )}
    </Box>
  );
}
