import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Image as ImageIcon,
  Maximize2,
  Pause,
  Play,
  Presentation,
  RotateCcw,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ExplainerLesson, ExplainerScene, VisualArtifact } from '../agent/tools';

interface VisualStageCardProps {
  visual: VisualArtifact | null;
  explainer: ExplainerLesson | null;
  activeTab: 'visual' | 'explainer';
  onSwitchTab: (tab: 'visual' | 'explainer') => void;
  onCloseVisual: () => void;
  onCloseExplainer: () => void;
  onAskEveToExplainScene?: (lessonTitle: string, scene: ExplainerScene) => void;
  ttsPlayingId?: string | null;
  onReadAloud?: (text: string, itemId?: string) => Promise<void> | void;
}

function parseSvgDimensions(svgMarkup: string): { width: number; height: number } {
  const vbMatch = svgMarkup.match(/viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
  if (vbMatch) {
    const w = Math.max(320, Math.round(Number(vbMatch[1]) || 1280));
    const h = Math.max(240, Math.round(Number(vbMatch[2]) || 780));
    return { width: w, height: h };
  }
  return { width: 1280, height: 780 };
}

function downloadSvgAsPng(svgMarkup: string, filenameBase: string): void {
  const dims = parseSvgDimensions(svgMarkup);
  const ensuredSvg = svgMarkup.includes('width=')
    ? svgMarkup
    : svgMarkup.replace(/<svg\b/i, `<svg width="${dims.width}" height="${dims.height}"`);
  const blob = new Blob([ensuredSvg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.onload = () => {
    const scale = 4; // Ultra-HD 4K crisp raster export (zero blur on zoom)
    const width = (img.naturalWidth || dims.width) * scale;
    const height = (img.naturalHeight || dims.height) * scale;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#100e18';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) {
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement('a');
          a.href = pngUrl;
          a.download = `${filenameBase.replace(/\.svg$/i, '')}-4k.png`;
          a.click();
          URL.revokeObjectURL(pngUrl);
        }
      }, 'image/png');
    }
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

export function VisualStageCard({
  visual,
  explainer,
  activeTab,
  onSwitchTab,
  onCloseVisual,
  onCloseExplainer,
  onAskEveToExplainScene,
  ttsPlayingId,
  onReadAloud,
}: VisualStageCardProps) {
  const [minimized, setMinimized] = useState(false);
  const [sceneIndex, setSceneIndex] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zoomScale, setZoomScale] = useState(1.25);

  useEffect(() => {
    if (explainer) {
      setSceneIndex(0);
      setAutoPlay(true);
      setMinimized(false);
    }
  }, [explainer?.explainerId]);

  useEffect(() => {
    if (visual) {
      setMinimized(false);
    }
  }, [visual?.visualId]);

  useEffect(() => {
    if (!autoPlay || activeTab !== 'explainer' || !explainer || explainer.scenes.length <= 1 || minimized) {
      return;
    }
    const id = window.setInterval(() => {
      setSceneIndex((prev) => {
        if (prev + 1 >= explainer.scenes.length) {
          setAutoPlay(false);
          return prev;
        }
        return prev + 1;
      });
    }, 8500);
    return () => window.clearInterval(id);
  }, [autoPlay, activeTab, explainer, minimized]);

  if (!visual && !explainer) return null;

  const showingExplainer = activeTab === 'explainer' && explainer !== null;
  const currentVisual = !showingExplainer ? visual : null;
  const scenes = explainer?.scenes ?? [];
  const safeIdx = Math.min(sceneIndex, Math.max(0, scenes.length - 1));
  const currentScene = scenes[safeIdx];

  const handleCloseCurrent = () => {
    if (showingExplainer) {
      onCloseExplainer();
      if (visual) onSwitchTab('visual');
    } else {
      onCloseVisual();
      if (explainer) onSwitchTab('explainer');
    }
  };

  return (
    <div className="visual-stage-card">
      <div className="yt-player-head">
        <div className="yt-player-title-wrap">
          <span className="yt-badge" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
            {showingExplainer ? <Presentation size={12} /> : <ImageIcon size={12} />}
            {showingExplainer ? 'Whiteboard Explainer' : 'Visual Studio'}
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="yt-player-title">
              {showingExplainer ? explainer?.title : currentVisual?.title}
            </div>
            <div className="yt-player-sub">
              {showingExplainer
                ? `Scene ${safeIdx + 1} of ${scenes.length} · Beginner Visual Teacher Mode`
                : `${currentVisual?.mode?.toUpperCase() || 'VISUAL'} · ${currentVisual?.engine || 'Eve Visual Studio'}`}
            </div>
          </div>
        </div>

        <div className="yt-player-controls">
          {visual && explainer && (
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                type="button"
                className={`btn yt-action-btn ${!showingExplainer ? 'btn-luxury' : ''}`}
                onClick={() => onSwitchTab('visual')}
              >
                Image
              </button>
              <button
                type="button"
                className={`btn yt-action-btn ${showingExplainer ? 'btn-luxury' : ''}`}
                onClick={() => onSwitchTab('explainer')}
              >
                Explainer
              </button>
            </div>
          )}

          {!showingExplainer && currentVisual && (
            <>
              {onReadAloud && (currentVisual.caption || (currentVisual.takeaways && currentVisual.takeaways.length > 0)) && (
                <button
                  type="button"
                  className="btn yt-action-btn"
                  onClick={() =>
                    void onReadAloud(
                      `${currentVisual.title}. ${currentVisual.caption || ''} ${(currentVisual.takeaways || []).join('. ')}`,
                      `vis_${currentVisual.visualId}`,
                    )
                  }
                  title="Listen to explanation using Eve TTS (gemini-3.8-flash-tts)"
                >
                  <Volume2 size={12} />
                  <span>{ttsPlayingId === `vis_${currentVisual.visualId}` ? 'Stop Audio' : 'Listen'}</span>
                </button>
              )}
              <button
                type="button"
                className="btn yt-action-btn"
                onClick={() => {
                  setZoomScale(1.25);
                  setZoomOpen(true);
                }}
                title="Open crisp full-screen vector zoom"
              >
                <Maximize2 size={12} />
                <span>Zoom</span>
              </button>
              {currentVisual.kind === 'svg' && currentVisual.svgMarkup ? (
                <>
                  <button
                    type="button"
                    className="btn yt-action-btn"
                    onClick={() => downloadSvgAsPng(currentVisual.svgMarkup!, currentVisual.filename)}
                    title="Download crisp 4K Ultra-HD PNG image"
                  >
                    <Download size={12} />
                    <span>Save PNG (4K)</span>
                  </button>
                  <a
                    href={currentVisual.downloadUrl}
                    download={currentVisual.filename}
                    className="btn yt-action-btn"
                    title="Download infinite-sharpness vector SVG"
                  >
                    <Download size={12} />
                    <span>SVG</span>
                  </a>
                </>
              ) : (
                <a
                  href={currentVisual.downloadUrl}
                  download={currentVisual.filename}
                  className="btn yt-action-btn"
                >
                  <Download size={12} />
                  <span>Save Image</span>
                </a>
              )}
            </>
          )}

          {showingExplainer && currentScene && (
            <>
              <button
                type="button"
                className="btn yt-action-btn"
                onClick={() => {
                  setZoomScale(1.25);
                  setZoomOpen(true);
                }}
                title="Open full-screen zoom"
              >
                <Maximize2 size={12} />
                <span>Zoom</span>
              </button>
              <button
                type="button"
                className="btn yt-action-btn"
                onClick={() =>
                  downloadSvgAsPng(currentScene.svgMarkup, `explainer-step-${safeIdx + 1}`)
                }
                title="Download this board scene as crisp 4K PNG"
              >
                <Download size={12} />
                <span>Save Slide (4K)</span>
              </button>
            </>
          )}

          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? 'Expand visual card' : 'Minimize visual card'}
          >
            {minimized ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>

          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={handleCloseCurrent}
            aria-label="Close visual card"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="visual-stage-body">
          {!showingExplainer && currentVisual && (
            <>
              <div
                className="visual-canvas-frame clickable"
                onClick={() => {
                  setZoomScale(1.25);
                  setZoomOpen(true);
                }}
                title="Click to inspect in full-screen HD zoom"
              >
                {currentVisual.kind === 'svg' && currentVisual.svgMarkup ? (
                  <div
                    className="visual-svg-host"
                    dangerouslySetInnerHTML={{ __html: currentVisual.svgMarkup }}
                  />
                ) : (
                  <img
                    src={currentVisual.imageUrl}
                    alt={currentVisual.title}
                    className="visual-raster-img"
                  />
                )}
              </div>

              {currentVisual.caption && (
                <div className="visual-caption">{currentVisual.caption}</div>
              )}

              {currentVisual.takeaways && currentVisual.takeaways.length > 0 && (
                <div className="visual-takeaways">
                  {currentVisual.takeaways.map((pt, i) => (
                    <span key={i} className="link-pill">
                      <span>{pt}</span>
                    </span>
                  ))}
                </div>
              )}

              {currentVisual.nanoBananaNote && (
                <div className="visual-tier-note">{currentVisual.nanoBananaNote}</div>
              )}
            </>
          )}

          {showingExplainer && currentScene && (
            <>
              <div className="explainer-scene-pills">
                {scenes.map((sc, idx) => (
                  <button
                    key={sc.step + '-' + idx}
                    type="button"
                    className={`yt-alt-pill ${idx === safeIdx ? 'active' : ''}`}
                    onClick={() => {
                      setAutoPlay(false);
                      setSceneIndex(idx);
                    }}
                  >
                    <span>
                      {idx + 1}. {sc.heading}
                    </span>
                  </button>
                ))}
              </div>

              <div className="explainer-board-grid">
                <div className="visual-canvas-frame">
                  <div
                    className="visual-svg-host"
                    dangerouslySetInnerHTML={{ __html: currentScene.svgMarkup }}
                  />
                </div>
                <div className="explainer-notes-col">
                  <div className="explainer-step-title">
                    Step {safeIdx + 1}: {currentScene.heading}
                  </div>
                  <ul className="explainer-board-list">
                    {currentScene.boardPoints.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                  {currentScene.teacherScript && (
                    <div className="explainer-script-box">{currentScene.teacherScript}</div>
                  )}
                </div>
              </div>

              <div className="explainer-controls-bar">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn yt-action-btn"
                    disabled={safeIdx === 0}
                    onClick={() => {
                      setAutoPlay(false);
                      setSceneIndex((p) => Math.max(0, p - 1));
                    }}
                  >
                    <ChevronLeft size={13} />
                    <span>Prev</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-luxury yt-action-btn"
                    onClick={() => setAutoPlay((p) => !p)}
                  >
                    {autoPlay ? <Pause size={12} /> : <Play size={12} />}
                    <span>{autoPlay ? 'Pause Board' : 'Play Slides'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn yt-action-btn"
                    disabled={safeIdx + 1 >= scenes.length}
                    onClick={() => {
                      setAutoPlay(false);
                      setSceneIndex((p) => Math.min(scenes.length - 1, p + 1));
                    }}
                  >
                    <span>Next</span>
                    <ChevronRight size={13} />
                  </button>
                </div>

                {onAskEveToExplainScene && (
                  <button
                    type="button"
                    className="btn yt-action-btn"
                    onClick={() => onAskEveToExplainScene(explainer!.title, currentScene)}
                  >
                    <Volume2 size={12} />
                    <span>Have Eve Teach This Step</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {zoomOpen && (
        <div
          className="visual-zoom-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="HD Vector Zoom Viewer"
          onClick={() => setZoomOpen(false)}
        >
          <div className="visual-zoom-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="visual-zoom-toolbar">
              <div style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {showingExplainer ? `${explainer?.title} · Step ${safeIdx + 1}` : currentVisual?.title}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn yt-action-btn"
                  onClick={() => setZoomScale((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
                >
                  <ZoomOut size={13} />
                </button>
                <span className="pill" style={{ padding: '4px 10px', fontSize: 11.5 }}>
                  {Math.round(zoomScale * 100)}%
                </span>
                <button
                  type="button"
                  className="btn yt-action-btn"
                  onClick={() => setZoomScale((z) => Math.min(3.5, +(z + 0.25).toFixed(2)))}
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className="btn yt-action-btn"
                  onClick={() => setZoomScale(1)}
                  title="Reset 100%"
                >
                  <RotateCcw size={12} />
                  <span>100%</span>
                </button>
                {((!showingExplainer && currentVisual?.kind === 'svg' && currentVisual.svgMarkup) ||
                  (showingExplainer && currentScene?.svgMarkup)) && (
                  <button
                    type="button"
                    className="btn btn-luxury yt-action-btn"
                    onClick={() =>
                      downloadSvgAsPng(
                        showingExplainer ? currentScene!.svgMarkup : currentVisual!.svgMarkup!,
                        showingExplainer ? `explainer-step-${safeIdx + 1}` : currentVisual!.filename,
                      )
                    }
                  >
                    <Download size={12} />
                    <span>Save 4K PNG</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-icon yt-icon-btn"
                  onClick={() => setZoomOpen(false)}
                  aria-label="Close zoom viewer"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="visual-zoom-scroll">
              <div
                className="visual-zoom-stage"
                style={{ width: `${Math.round(zoomScale * 100)}%` }}
              >
                {showingExplainer && currentScene ? (
                  <div
                    className="visual-zoom-svg"
                    dangerouslySetInnerHTML={{ __html: currentScene.svgMarkup }}
                  />
                ) : currentVisual?.kind === 'svg' && currentVisual.svgMarkup ? (
                  <div
                    className="visual-zoom-svg"
                    dangerouslySetInnerHTML={{ __html: currentVisual.svgMarkup }}
                  />
                ) : currentVisual ? (
                  <img
                    src={currentVisual.imageUrl}
                    alt={currentVisual.title}
                    style={{ width: '100%', height: 'auto', display: 'block', borderRadius: 12 }}
                  />
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
