import { z } from 'zod';
const shortText=(max=500)=>z.string().trim().min(1).max(max);
export const itemSchema=z.object({description:shortText(300),quantity:z.number().finite().positive().max(100000),unit_price:z.number().finite().min(0).max(100000000)}).strict();
export const sectionSchema=z.object({heading:shortText(160),body:shortText(10000)}).strict();
export const proposalSchema=z.object({title:shortText(200),client_name:shortText(160),client_email:z.string().trim().email().max(254).optional().or(z.literal('')),summary:z.string().trim().max(10000).default(''),sections:z.array(sectionSchema).max(30).default([]),line_items:z.array(itemSchema).max(100).default([]),currency:z.enum(['USD','EUR','GBP','INR']).default('USD'),valid_until:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),terms:z.string().trim().max(10000).default('')}).strict();
export const responseSchema=z.object({action:z.enum(['accept','decline']),name:shortText(120),comment:z.string().trim().max(2000).optional().default('')}).strict();
export function totalOf(items=[]){return items.reduce((sum,x)=>sum+(Number(x.quantity)*Number(x.unit_price)),0);}

export const templateSchema=z.object({
 name:shortText(120),
 description:z.string().trim().max(500).default(''),
 title:z.string().trim().max(200).default(''),
 summary:z.string().trim().max(10000).default(''),
 sections:z.array(sectionSchema).max(30).default([]),
 line_items:z.array(itemSchema).max(100).default([]),
 currency:z.enum(['USD','EUR','GBP','INR']).default('USD'),
 terms:z.string().trim().max(10000).default('')
}).strict();
