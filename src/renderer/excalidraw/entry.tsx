/**
 * The drawing editor's bundle (out/renderer/excalidraw.js, built by build.mjs): React, Excalidraw, Excaliboard's
 * editor and figures, and Longhand's session. drawings.js loads it the first time a drawing opens; it hands the main
 * bundle what it needs on window.LonghandExcalidraw.
 */
import './styles.css';
import { DrawingSession } from './session';
import { EMPTY_SCENE } from './scene';
import { validViewState } from './view-state';
import { isToolbarMode } from './modes';

declare global {
  interface Window {
    LonghandExcalidraw?: unknown;
  }
}

window.LonghandExcalidraw = { DrawingSession, EMPTY_SCENE, validViewState, isToolbarMode };
