import { Button, Stack } from '@mui/material';
import DescriptionIcon from '@mui/icons-material/Description';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import { syllabusUrl } from '../api';

// "View syllabus", plus "PDF" for syllabi that were posted as web pages:
// the scraper prints those to PDF so every syllabus can be saved as one.
export default function SyllabusButtons({ offering, hidePdfOnMobile = false }) {
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center' }}>
      <Button
        variant="contained"
        startIcon={<DescriptionIcon />}
        href={syllabusUrl(offering.fileId)}
        target="_blank"
        rel="noopener"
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
