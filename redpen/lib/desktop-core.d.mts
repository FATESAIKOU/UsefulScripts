import type {Kind, Mark, Numbered, Page, Rect, Shot, Input} from '../core/core.js'

export type ShotFile = Shot & {name:string; page:number}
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

export function rebind(page:Page, marks:Mark[]): Mark[]
export function restore(pages:Page[], marks:Mark[]): {marks:Mark[]; moved:number}
export function planShots(page:Page, marks:Numbered[]): Shot[]
export function buildFeedback(input:FeedbackInput): Feedback
