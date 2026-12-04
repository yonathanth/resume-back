// Kinds of work for the job search's quick filters (the chips above the list).
// Jobs don't carry a category yet, so each one is a set of words to look for
// in the title: a job is in the category if its title contains any of them
// (case-insensitive, anywhere in the title, so "pharmac" finds pharmacist and
// pharmacy). Good enough to make the list relevant in one tap; a real
// category on each job can replace it later without changing the API.

export const JOB_CATEGORIES = {
  healthcare: [
    "nurse", "nursing", "medical", "clinical", "clinic", "physician", "therapist", "pharmac", "dental", "health",
    "patient", "caregiver", "surgical", "radiolog", "paramedic", "phlebotom", "hospital",
  ],
  sales: ["sales", "account executive", "account manager", "business development", "sdr", "bdr"],
  admin: ["administrative", "admin ", "assistant", "receptionist", "office", "clerk", "scheduler", "secretary"],
  customer_service: ["customer", "client service", "call center", "contact center", "support specialist", "support representative"],
  engineering: ["engineer", "developer", "software", "devops", "programmer", "data scientist", "it support", "information technology", "systems administrator"],
  finance: ["finance", "financial", "accountant", "accounting", "controller", "audit", "tax", "payroll", "bookkeep", "treasury"],
  marketing: ["marketing", "content", "brand", "communications", "seo", "social media", "copywriter"],
  retail_hospitality: ["retail", "store", "cashier", "barista", "restaurant", "hotel", "waiter", "cook", "chef", "crew member", "merchandis", "hospitality", "housekeep"],
  trades_logistics: ["warehouse", "driver", "technician", "mechanic", "electrician", "logistics", "maintenance", "forklift", "delivery driver", "production associate", "production operator", "manufacturing", "plumber", "hvac"],
  education: ["teacher", "tutor", "instructor", "professor", "education", "school", "teaching"],
} as const satisfies Record<string, readonly string[]>;

export type JobCategory = keyof typeof JOB_CATEGORIES;

export const JOB_CATEGORY_KEYS = Object.keys(JOB_CATEGORIES) as [JobCategory, ...JobCategory[]];
