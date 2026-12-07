import Renderer from 'webGPU-framework/renderer/render/Renderer';
import ComputeShader from 'webGPU-framework/renderer/material/ComputeShader';
import VertexFragmentShader from 'webGPU-framework/renderer/material/VertexFragmentShader';
import RenderTexture from 'webGPU-framework/renderer/texture/RenderTexture';
import Vector2 from 'webGPU-framework/renderer/math/Vector2';
import DebugText, { DebugColor, DebugTextLine } from './DebugText';
import debugColors from './debugColors.wgsl?raw';
import lightmapDebugRecord from './lightmapDebugRecord.wgsl?raw';
import lightmapDebugGraph from './lightmapDebugGraph.wgsl?raw';

//the frames the graphs show, a bar each, and the words per frame in history (STRIDE of lightmapDebugRecord.wgsl)
const FRAME_COUNT = 512;
const HISTORY_STRIDE = 10;
//the frames the numbers of the text are the mean of
const MEAN_FRAMES = 30;
//the size of the graphs and the distance of the panel to the left and the bottom of the screen, in CSS pixels
const WIDTH = 512;
const PATHS_HEIGHT = 96;
const CELLS_HEIGHT = 64;
const GAP = 4;
const MARGIN_LEFT = 8;
const MARGIN_BOTTOM = 8;

//the numbers of the text in the values buffer, written by lightmapDebugRecord.wgsl (V_*). _PCT: of the cells of the
//screen, in tenths of a percent
const VALUE = {
  TILES: 0, TILES_PCT: 1, CELLS: 2,
  SKY: 3, SKY_PCT: 4, NO_ROOM: 5, NO_ROOM_PCT: 6, RESOLVED: 7, RESOLVED_PCT: 8, LOST: 9, LOST_PCT: 10,
  CAPPED: 11, CAPPED_PCT: 12, TRACED: 13, TRACED_PCT: 14, BID: 15, BID_PCT: 16,
  TRACED_OF_BID: 17, WON_OF_BID: 18, TRACED_OF_WON: 19, VISIBILITY: 20, VISIBILITY_PCT: 21,
  PATHS_K: 22, TRACED_PATHS_K: 23, FRAMES: 24,
};
const VALUE_COUNT = 32;

/** What the CPU knows of the lightmap for the text of the panel, see LightmapDebugPanel.draw. */
export type LightmapDebugInfo = {
  size: number;
  tileSlots: number;
  //the lightmap updated in this frame
  updating: boolean;
  //the sun or a dragged model changes the light, so resolved texels take samples again (see getCountMax in
  //updateVirtualLightmap.wgsl)
  lightChanging: boolean;
  sampleCount: number;
  //the cap of the paths per frame, in thousands
  traceSamplesMaxK: number;
  accumulationMax: number;
  //the size of the cells of the screen in pixels
  cellSize: number;
};

/*
The debug panel of the virtual lightmap (its rayGraph param), in the bottom left of the screen: text over 2 graphs of
the last FRAME_COUNT frames. Adjusted from the one of the sky visibility lightmap of MapWorld (raytracedMap).
-the cells of the screen per frame, stacked by what they did with their indirect texel (the colors of the text):
 traced, won their bid but over the cap (capped), lost their bid to another cell on the same texel, on a resolved
 texel, no room in the lightmap, sky. Counted on the GPU by stats_main of updateVirtualLightmap.wgsl, a pass the
 lightmap dispatches only while the panel is on (see VirtualLightmap.update)
-the paths per frame, asked for (green) and traced (dark green), and the cap traceSamplesMax (red)
-the text: the means of the last MEAN_FRAMES updates, the tiles of the lightmap in use, the cells that only trace the
 visibility of the sun, and what the CPU knows
None of the counts are read back: lightmapDebugRecord.wgsl copies them into a ring (history) and works out the numbers
of the text (values), the graphs and the text read those on the GPU. Every frame the panel is drawn in gets a bar, empty
when the lightmap didn't update (see record). After a frame without a draw (the panel off, another draw mode) the graphs
start empty. Made when the panel is first on: off it costs nothing.
 */
export default class LightmapDebugPanel {
  private renderer: Renderer;
  private historyBuffer: GPUBuffer;
  private valuesBuffer: GPUBuffer;
  private recordShader: ComputeShader;
  private material: VertexFragmentShader;
  private text: DebugText;
  private readonly canvasSize = new Vector2();
  private head = 0;
  //the frame number of the slot at head
  private frame = -2;
  //record was called in this frame
  private recorded = false;
  private tileSlots = 0;

  constructor(renderer: Renderer, traceArgsBuffer: GPUBuffer) {
    this.renderer = renderer;
    this.historyBuffer = renderer.createBuffer(FRAME_COUNT * HISTORY_STRIDE * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.valuesBuffer = renderer.createBuffer(VALUE_COUNT * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.recordShader = new ComputeShader(renderer, 'lightmapDebugRecord', lightmapDebugRecord);
    this.recordShader.setBuffer('traceArgs', traceArgsBuffer);
    this.recordShader.setBuffer('history', this.historyBuffer);
    this.recordShader.setBuffer('values', this.valuesBuffer);
    this.recordShader.setFloat('meanFrames', MEAN_FRAMES);
    this.material = new VertexFragmentShader(renderer, 'lightmapDebugGraph', lightmapDebugGraph, { includes: [debugColors] });
    this.material.depthWriteEnabled = false;
    this.material.depthCompare = 'always';
    //the triangles of the rect turn clockwise on the screen
    this.material.cullMode = 'none';
    this.material.setAlphaBlending();
    this.material.setBuffer('history', this.historyBuffer);
    this.text = new DebugText(renderer);
    this.text.setValues(this.valuesBuffer);
  }

  //the slot of this frame: the next one, or the first one of empty graphs after a gap
  private startFrame(): void {
    const frame = this.renderer.time.frameNumber;
    if (frame === this.frame) return;
    if (frame === this.frame + 1) {
      this.head = (this.head + 1) % FRAME_COUNT;
    } else {
      this.renderer.clearBuffer(this.historyBuffer);
      this.head = 0;
    }
    this.frame = frame;
    this.recorded = false;
  }

  private dispatchRecord(wantedIndex: number, sampleCount: number, traceCellsMax: number): void {
    this.recordShader.setFloat('head', this.head);
    this.recordShader.setFloat('wantedIndex', wantedIndex);
    this.recordShader.setFloat('sampleCount', sampleCount);
    this.recordShader.setFloat('traceCellsMax', traceCellsMax);
    this.recordShader.setFloat('tileSlots', this.tileSlots);
    this.renderer.dispatchCompute(this.recordShader);
  }

  /**
   * The counts of this frame, after the update of the lightmap and its stats pass: traceArgs[wantedIndex] (the cells
   * that won a bid), traceArgs[3] up to traceCellsMax (the ones that traced), and the cells of the stats pass in
   * traceArgs[12..15]. sampleCount: the paths per cell.
   */
  public record(wantedIndex: number, sampleCount: number, traceCellsMax: number, tileSlots: number): void {
    this.startFrame();
    this.tileSlots = tileSlots;
    this.dispatchRecord(wantedIndex, sampleCount, traceCellsMax);
    this.recorded = true;
  }

  //the text: what the CPU knows as text, the counts as numbers of values
  private getLines(info: LightmapDebugInfo): DebugTextLine[] {
    const { Dim, Green, Orange, Yellow, Blue, Red, Cyan } = DebugColor;
    const count = (label: string, value: number, color: DebugColor) =>
      new DebugTextLine().text(`  ${label}`, color).pad(14).number(value, 7, false, color).text(' ').percent(value + 1, color);
    return [
      new DebugTextLine().text('VIRTUAL LIGHTMAP', Cyan).text(`  ${info.size} x ${info.size}  `, Dim)
        .text(info.lightChanging ? 'light changing' : 'light steady', info.lightChanging ? Yellow : Green)
        .text(info.updating ? ', updating' : ', idle', Dim),
      new DebugTextLine().text('tiles', Dim).pad(14).number(VALUE.TILES, 7).text(' ').percent(VALUE.TILES_PCT)
        .text(` of ${info.tileSlots} slots`, Dim),
      new DebugTextLine().text('paths', Dim).pad(14).number(VALUE.TRACED_PATHS_K, 6).text('k traced of').number(VALUE.PATHS_K, 6).text('k asked')
        .text(`, ${info.traceSamplesMaxK}k max`, Dim),
      new DebugTextLine().text('', Dim).pad(14).text(`${info.sampleCount} per cell`)
        .text(` (sampleCount), resolved at ${info.accumulationMax}`, Dim),
      new DebugTextLine().text('screen cells', Dim).pad(14).number(VALUE.CELLS, 7).text(`  of ${info.cellSize} px, mean of`, Dim)
        .number(VALUE.FRAMES, 3, false, Dim).text(' frames', Dim),
      count('traced', VALUE.TRACED, Green),
      count('capped', VALUE.CAPPED, Orange),
      count('lost bid', VALUE.LOST, Yellow),
      count('resolved', VALUE.RESOLVED, Blue),
      count('no room', VALUE.NO_ROOM, Red),
      count('sky', VALUE.SKY, Dim),
      new DebugTextLine().text('contributed', Dim).pad(14).percent(VALUE.TRACED_OF_BID, Green).text(' of the', Dim)
        .number(VALUE.BID, 7).text(' bids', Dim),
      new DebugTextLine().text('  won', Dim).pad(14).percent(VALUE.WON_OF_BID, Yellow).text(' of bids, then ', Dim)
        .percent(VALUE.TRACED_OF_WON, Orange).text(' under the cap', Dim),
      new DebugTextLine().text('sun only', Dim).pad(14).number(VALUE.VISIBILITY, 7).text(' ').percent(VALUE.VISIBILITY_PCT)
        .text(' trace the visibility only', Dim),
      new DebugTextLine().text('graphs: cells per frame as above, paths asked / traced / max', Dim),
    ];
  }

  /**
   * Over destination (null: the canvas), after everything else of the frame. pathsMax: the paths at the top of the
   * graph, pathsLimit: the cap of the paths per frame, a red line when it is below pathsMax.
   */
  public draw(info: LightmapDebugInfo, pathsMax: number, pathsLimit: number, destination: RenderTexture | null = null): void {
    this.startFrame();
    //the lightmap didn't update this frame: an empty bar
    if (!this.recorded) {
      this.tileSlots = info.tileSlots;
      this.dispatchRecord(4, 0, 0);
    }

    const canvas = this.renderer.canvas;
    const targetWidth = destination ? destination.width : canvas.width;
    const targetHeight = destination ? destination.height : canvas.height;
    const ratio = this.renderer.canvasManager.pixelRatio;
    const left = MARGIN_LEFT * ratio;
    const width = Math.max(1, Math.min(WIDTH * ratio, targetWidth - 2 * left));
    const pathsHeight = Math.max(1, Math.min(PATHS_HEIGHT * ratio, targetHeight / 4));
    const cellsHeight = Math.max(1, Math.min(CELLS_HEIGHT * ratio, targetHeight / 6));
    const gap = GAP * ratio;
    const pathsTop = Math.max(0, targetHeight - MARGIN_BOTTOM * ratio - pathsHeight);
    const cellsTop = Math.max(0, pathsTop - gap - cellsHeight);
    this.material.setVector2('canvasSize', this.canvasSize.setValues(targetWidth, targetHeight));
    this.material.setFloat('head', this.head);
    this.material.setFloat('pathsMax', Math.max(pathsMax, 1));
    this.material.setFloat('pathsLimit', pathsLimit < pathsMax ? pathsLimit : 0);
    this.material.setFloat('lineWidth', Math.max(1, Math.round(ratio)));
    this.renderer.startRenderPass(destination, { colorClear: false, depthClear: false }, 0, 'lightmapDebugPanel');
    this.material.setUniform('rect', [left, pathsTop, width, pathsHeight]);
    this.material.setFloat('graph', 0);
    this.renderer.drawVertices(6, this.material);
    this.material.setUniform('rect', [left, cellsTop, width, cellsHeight]);
    this.material.setFloat('graph', 1);
    this.renderer.drawVertices(6, this.material);

    this.text.setLines(this.getLines(info));
    this.text.draw(left, Math.max(0, cellsTop - gap - this.text.height), destination);
  }

  public destruct(): void {
    this.historyBuffer.destroy();
    this.valuesBuffer.destroy();
    this.text.destruct();
  }
}
