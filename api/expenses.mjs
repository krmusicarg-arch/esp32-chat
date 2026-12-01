import { configFromEnv } from "../lib/assistant.mjs";
import { createSupabaseClient } from "../database/supabase.mjs";
import { createExpensesApi } from "../lib/expenses_api.mjs";
let handler;
export default async function expenses(req,res){if(!handler){const config=configFromEnv();handler=createExpensesApi({config,supabase:createSupabaseClient(config)});}return handler(req,res);}
