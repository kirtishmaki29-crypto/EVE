<?php

namespace App\Http\Controllers;

use Dompdf\Dompdf;
use Dompdf\Options;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

class PdfController extends Controller
{
    public function store(Request $request): JsonResponse
    {
        @set_time_limit(180);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'title' => ['required', 'string', 'max:200'],
            'subtitle' => ['nullable', 'string', 'max:300'],
            'sections' => ['required', 'array', 'min:1'],
            'sections.*.heading' => ['required', 'string', 'max:200'],
            'sections.*.content' => ['nullable', 'string'],
            'sections.*.bullets' => ['nullable', 'array'],
            'sections.*.bullets.*' => ['string'],
            'sections.*.repeatedTopics' => ['nullable', 'array'],
            'sections.*.repeatedTopics.*' => ['string'],
            'sections.*.repeatedQuestions' => ['nullable', 'array'],
            'sections.*.repeatedQuestions.*' => ['string'],
            'sections.*.studySteps' => ['nullable', 'array'],
            'sections.*.studySteps.*' => ['string'],
            'sections.*.links' => ['nullable', 'array'],
            'links' => ['nullable', 'array'],
        ]);

        $pdf = self::buildAndStorePdf(
            (string) $user['id'],
            $data['title'],
            $data['subtitle'] ?? null,
            $data['sections'],
            $data['links'] ?? [],
        );

        return response()->json($pdf);
    }

    public function download(Request $request, string $id): BinaryFileResponse|JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $safeId = preg_replace('/[^a-zA-Z0-9_-]/', '', $id);
        $metaPath = "pdfs/{$safeId}.json";
        $pdfPath = "pdfs/{$safeId}.pdf";

        if (! Storage::disk('local')->exists($metaPath) || ! Storage::disk('local')->exists($pdfPath)) {
            return response()->json(['error' => 'PDF not found.'], 404);
        }

        $meta = json_decode((string) Storage::disk('local')->get($metaPath), true);
        if (! is_array($meta) || (string) ($meta['userId'] ?? '') !== (string) $user['id']) {
            return response()->json(['error' => 'Unauthorized.'], 403);
        }

        $filename = (string) ($meta['filename'] ?? "{$safeId}.pdf");
        $absolutePath = Storage::disk('local')->path($pdfPath);

        return response()->download($absolutePath, $filename, [
            'Content-Type' => 'application/pdf',
        ]);
    }

    /**
     * Builds a clean printable HTML-to-PDF document and persists it for the user.
     *
     * @param  array<int, array<string, mixed>>  $sections
     * @param  array<int, array<string, mixed>>  $links
     * @return array{pdfId: string, title: string, filename: string, downloadUrl: string, sizeBytes: int}
     */
    public static function buildAndStorePdf(
        string $userId,
        string $title,
        ?string $subtitle,
        array $sections,
        array $links = [],
    ): array {
        $pdfId = 'pdf_'.bin2hex(random_bytes(6));
        $slug = Str::slug(Str::limit($title, 48, '')) ?: 'eve-study-guide';
        $filename = "{$slug}.pdf";

        $html = self::renderPdfHtml($title, $subtitle, $sections, $links);

        $options = new Options();
        $options->set('defaultFont', 'DejaVu Sans');
        $options->set('isHtml5ParserEnabled', true);
        $options->set('isRemoteEnabled', false);

        $dompdf = new Dompdf($options);
        $dompdf->loadHtml($html, 'UTF-8');
        $dompdf->setPaper('A4', 'portrait');
        $dompdf->render();

        $output = $dompdf->output();
        Storage::disk('local')->put("pdfs/{$pdfId}.pdf", $output);
        Storage::disk('local')->put("pdfs/{$pdfId}.json", json_encode([
            'id' => $pdfId,
            'userId' => $userId,
            'title' => $title,
            'filename' => $filename,
            'createdAt' => now()->toIso8601String(),
        ], JSON_PRETTY_PRINT));

        return [
            'pdfId' => $pdfId,
            'title' => $title,
            'filename' => $filename,
            'downloadUrl' => "/api/pdfs/{$pdfId}/download",
            'sizeBytes' => strlen($output),
        ];
    }

    /**
     * @param  array<int, array<string, mixed>>  $sections
     * @param  array<int, array<string, mixed>>  $links
     */
    private static function renderPdfHtml(
        string $title,
        ?string $subtitle,
        array $sections,
        array $links,
    ): string {
        $esc = static fn (string $v): string => htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $sectionsHtml = '';
        foreach ($sections as $idx => $sec) {
            $heading = $esc((string) ($sec['heading'] ?? 'Section '.($idx + 1)));
            $content = trim((string) ($sec['content'] ?? ''));
            $bullets = is_array($sec['bullets'] ?? null) ? $sec['bullets'] : [];
            $repeatedTopics = is_array($sec['repeatedTopics'] ?? null) ? $sec['repeatedTopics'] : [];
            $repeatedQuestions = is_array($sec['repeatedQuestions'] ?? null) ? $sec['repeatedQuestions'] : [];
            $studySteps = is_array($sec['studySteps'] ?? null) ? $sec['studySteps'] : [];
            $secLinks = is_array($sec['links'] ?? null) ? $sec['links'] : [];

            $sectionsHtml .= '<div class="section">';
            $sectionsHtml .= '<h2>'.($idx + 1).'. '.$heading.'</h2>';

            if ($content !== '') {
                $paragraphs = preg_split('/\R{2,}/', $content) ?: [$content];
                foreach ($paragraphs as $p) {
                    $p = trim($p);
                    if ($p !== '') {
                        $sectionsHtml .= '<p>'.nl2br($esc($p)).'</p>';
                    }
                }
            }

            if (count($repeatedTopics) > 0) {
                $sectionsHtml .= '<div class="callout callout-topics"><strong>Most Repeated Exam Topics:</strong><ul>';
                foreach ($repeatedTopics as $t) {
                    $tStr = trim((string) $t);
                    if ($tStr !== '') {
                        $sectionsHtml .= '<li>'.$esc($tStr).'</li>';
                    }
                }
                $sectionsHtml .= '</ul></div>';
            }

            if (count($repeatedQuestions) > 0) {
                $sectionsHtml .= '<div class="callout callout-pyq"><strong>Most Repeated Questions (Exam Question Bank):</strong><ol>';
                foreach ($repeatedQuestions as $q) {
                    $qStr = trim((string) $q);
                    if ($qStr !== '') {
                        $sectionsHtml .= '<li>'.$esc($qStr).'</li>';
                    }
                }
                $sectionsHtml .= '</ol></div>';
            }

            if (count($studySteps) > 0) {
                $sectionsHtml .= '<div class="callout callout-steps"><strong>Step-Wise Preparation Plan:</strong><ol>';
                foreach ($studySteps as $st) {
                    $stStr = trim((string) $st);
                    if ($stStr !== '') {
                        $sectionsHtml .= '<li>'.$esc($stStr).'</li>';
                    }
                }
                $sectionsHtml .= '</ol></div>';
            }

            if (count($bullets) > 0) {
                $sectionsHtml .= '<div class="sec-sub"><strong>Key Takeaways &amp; Concepts:</strong><ul>';
                foreach ($bullets as $b) {
                    $bStr = trim((string) $b);
                    if ($bStr !== '') {
                        $sectionsHtml .= '<li>'.$esc($bStr).'</li>';
                    }
                }
                $sectionsHtml .= '</ul></div>';
            }

            if (count($secLinks) > 0) {
                $sectionsHtml .= '<div class="sec-links"><strong>Reference Links:</strong><ul>';
                foreach ($secLinks as $lnk) {
                    $url = trim((string) ($lnk['url'] ?? ''));
                    if ($url === '') {
                        continue;
                    }
                    $label = trim((string) ($lnk['title'] ?? $url));
                    $sectionsHtml .= '<li><a href="'.$esc($url).'">'.$esc($label).'</a><br><span class="url-text">'.$esc($url).'</span></li>';
                }
                $sectionsHtml .= '</ul></div>';
            }

            $sectionsHtml .= '</div>';
        }

        $linksHtml = '';
        if (count($links) > 0) {
            $linksHtml .= '<div class="section"><h2>Official &amp; Helpful Resource Links</h2><ul>';
            foreach ($links as $lnk) {
                $url = trim((string) ($lnk['url'] ?? ''));
                if ($url === '') {
                    continue;
                }
                $label = trim((string) ($lnk['title'] ?? $url));
                $linksHtml .= '<li><a href="'.$esc($url).'">'.$esc($label).'</a><br><span class="url-text">'.$esc($url).'</span></li>';
            }
            $linksHtml .= '</ul></div>';
        }

        $subHtml = $subtitle ? '<p class="subtitle">'.$esc($subtitle).'</p>' : '';
        $dateStr = now()->format('d M Y, h:i A');

        return <<<HTML
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  @page { margin: 20mm 18mm; }
  body {
    font-family: "DejaVu Sans", sans-serif;
    color: #1f191c;
    font-size: 11pt;
    line-height: 1.5;
  }
  .header {
    border-bottom: 2px solid #9a6748;
    padding-bottom: 10px;
    margin-bottom: 18px;
  }
  .brand {
    font-size: 9pt;
    letter-spacing: 2px;
    text-transform: uppercase;
    color: #9a6748;
    font-weight: bold;
    margin-bottom: 4px;
  }
  h1 {
    font-size: 18pt;
    margin: 0 0 4px 0;
    color: #151118;
  }
  .subtitle {
    margin: 0;
    font-size: 10pt;
    color: #5c5157;
  }
  .section {
    margin-bottom: 14px;
    padding: 11px 13px;
    border: 1px solid #e5d8cd;
    border-radius: 6px;
    background: #fcfaf7;
    page-break-inside: avoid;
  }
  h2 {
    font-size: 12.5pt;
    margin: 0 0 6px 0;
    color: #7d4e34;
  }
  p {
    margin: 0 0 7px 0;
  }
  ul {
    margin: 4px 0 6px 18px;
    padding: 0;
  }
  li {
    margin-bottom: 4px;
  }
  a {
    color: #1d4ed8;
    text-decoration: underline;
  }
  .url-text {
    font-size: 8.5pt;
    color: #6b6268;
    word-break: break-all;
  }
  .sec-links {
    margin-top: 8px;
    font-size: 9.5pt;
  }
  .sec-sub {
    margin-top: 6px;
  }
  .callout {
    margin: 8px 0;
    padding: 8px 11px;
    border-radius: 5px;
    font-size: 10pt;
  }
  .callout-topics {
    background: #f5eee6;
    border-left: 3px solid #9a6748;
  }
  .callout-pyq {
    background: #eef2ff;
    border-left: 3px solid #4f46e5;
  }
  .callout-steps {
    background: #ecfdf5;
    border-left: 3px solid #059669;
  }
  ol {
    margin: 4px 0 4px 18px;
    padding: 0;
  }
  .footer {
    margin-top: 18px;
    font-size: 8.5pt;
    color: #7c7177;
    text-align: right;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="brand">EVE · STRUCTURED STUDY &amp; RESEARCH BRIEF</div>
    <h1>{$esc($title)}</h1>
    {$subHtml}
  </div>
  {$sectionsHtml}
  {$linksHtml}
  <div class="footer">Generated by Eve · {$esc($dateStr)}</div>
</body>
</html>
HTML;
    }
}
