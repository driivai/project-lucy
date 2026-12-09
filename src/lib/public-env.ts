// Public (NEXT_PUBLIC_*) configuration. Safe to import from client components:
// these values are inlined into the browser bundle at build time.
export const publicEnv = {
  siteUrl: (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, ""),
  githubUrl: process.env.NEXT_PUBLIC_GITHUB_URL || "https://github.com/driivai/project-lucy",
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
};
