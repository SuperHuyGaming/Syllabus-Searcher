import { Button, Stack, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import DescriptionIcon from '@mui/icons-material/Description';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { syllabusUrl } from '../api';

// "View syllabus", plus "Preview" for PDFs/PDF copies when onPreview is provided,
// and "PDF" for syllabi that were posted as web pages:
// the scraper prints those to PDF so every syllabus can be saved as one.
// On phones "View syllabus" opens the PDF copy when there is one (a school web page is laid out
// for desktops and gets cut off, while the phone's PDF viewer fits it to the screen), and opens
// in the same tab so Back returns to the course.
export default function SyllabusButtons({ offering, hidePdfOnMobile = false, onPreview }) {
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const viewId = isPhone && offering.pdfFileId ? offering.pdfFileId : offering.fileId;
  const newTab = isPhone ? {} : { target: '_blank', rel: 'noopener' };
  const previewFileId = offering.pdfFileId || (offering.contentType === 'application/pdf' ? offering.fileId : null);
  // A PDF on another address (`linked`, `noPreview`) can't be read by the page, only opened.
  const canPreview = previewFileId && !offering.noPreview && !(offering.linked && !offering.pdfFileId);
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <Button
        variant="contained"
        startIcon={<DescriptionIcon />}
        href={syllabusUrl(viewId)}
        {...newTab}
        sx={{
          minHeight: { xs: 44, sm: 40 },
          px: { xs: 1.25, sm: 2 },
          minWidth: 0,
          whiteSpace: 'nowrap',
          '& .MuiButton-startIcon': { mr: { xs: 0.75, sm: 1 }, ml: { xs: -0.25, sm: -0.5 } },
        }}
      >
        View syllabus
      </Button>
      {onPreview && canPreview && (
        <Button
          variant="outlined"
          startIcon={<VisibilityIcon />}
          onClick={() => onPreview({ fileId: previewFileId })}
          sx={{
            minHeight: { xs: 44, sm: 40 },
            px: { xs: 1.25, sm: 2 },
            minWidth: 0,
            whiteSpace: 'nowrap',
            '& .MuiButton-startIcon': { mr: { xs: 0.75, sm: 1 }, ml: { xs: -0.25, sm: -0.5 } },
          }}
        >
          Preview
        </Button>
      )}
      {offering.pdfFileId && (
        <Button
          variant="outlined"
          startIcon={<PictureAsPdfIcon />}
          href={syllabusUrl(offering.pdfFileId)}
          target="_blank"
          rel="noopener"
          aria-label="Download as PDF"
          sx={{
            ...(hidePdfOnMobile && { display: { xs: 'none', sm: 'inline-flex' } }),
            minHeight: { xs: 44, sm: 40 },
            whiteSpace: 'nowrap',
          }}
        >
          PDF
        </Button>
      )}
    </Stack>
  );
}
