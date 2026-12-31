export type Box      = {x:number; y:number; w:number; h:number}
export type Rect     = [x:number, y:number, w:number, h:number]
export type Item     = {id:string; box:Box; parent:string|null; text:string|null; line:number|null}
export type Page     = {width:number; height:number; items:Item[]}
export type Tile     = {image:CanvasImageSource; y:number; height:number}
export type Kind     = "html"|"pdf"|"pptx"|"image"|"text"
export type Input    = "typed"|"phrase"
export type Target   = {box:Rect; itemId:string|null; label:string}
export type Mark     = {page:number; box:Rect|null; itemId:string|null; label:string; comment:string; input:Input; sent?:boolean}
export type Numbered = Mark & {n:number}
export type Shot     = {y0:number; w:number; h:number; scale:number; width:number; height:number; ns:number[]}
export type ShotFile = Shot & {name:string; page:number}
export type Ctx = {
  fillStyle:unknown; font:string; textAlign:string; textBaseline:string
  drawImage(image:CanvasImageSource, dx:number, dy:number, dw:number, dh:number):void
  fillRect(x:number, y:number, w:number, h:number):void
  beginPath():void
  arc(x:number, y:number, r:number, start:number, end:number):void
  fill():void
  fillText(text:string, x:number, y:number):void
}
export type FeedbackInput = {dir:string; files:{
  path:string; sha256:string; changed:boolean; kind:Kind; warnings:string[]
  pages:Page[]; marks:Numbered[]; shots:ShotFile[] }[]}
export type Screenshot = {file:string; page:number; width:number; height:number; region:Rect}
export type FeedbackComment = {
  n:number; page:number; screenshot:string; box_px:Rect|null; element:string|null; line:number|null
  pointed_at:string; element_text:string|null; comment:string; input:Input }
export type Feedback = {schema:1; dir:string; files:{
  path:string; sha256:string; changed:boolean; kind:Kind; pages:number; warnings:string[]
  screenshots:Screenshot[]; comments:FeedbackComment[] }[]}

export const CORE_VERSION: 1
export const PHRASES: readonly string[]
export function hitTest(page:Page, x:number, y:number, tol?:number): Item|null
export function parentOf(page:Page, item:Item): Item|null
export function nameOf(item:Item|null): string
export function markFromItem(page:Page, item:Item|null, x:number, y:number, unit?:number): Target
export function markFromArea(page:Page, box:Box): Target
export function boundsOf(points:[number,number][]): Box
export function rebind(page:Page, marks:Mark[]): Mark[]
export function restore(pages:Page[], marks:Mark[]): {marks:Mark[]; moved:number}
export function numberMarks(marks:Mark[]): Numbered[]
export function planShots(page:Page, marks:Numbered[]): Shot[]
export function drawShot(ctx:Ctx, tiles:Tile[], shot:Shot, marks:Numbered[]): void
export function buildFeedback(input:FeedbackInput): Feedback
