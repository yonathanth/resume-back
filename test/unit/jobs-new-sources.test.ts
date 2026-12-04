import { describe, expect, it } from "vitest";
import { candidateLanguages } from "../../src/services/jobs/candidate";
import { cvLanguages, detectLanguage } from "../../src/services/jobs/language";
import { normalizeSrPosting } from "../../src/services/jobs/sources/smartrecruiters";
import { isOpenToPublic, normalizeUsajobsItem, usajobsPeriod, type UsajobsItem } from "../../src/services/jobs/sources/usajobs";

describe("language detection", () => {
  it.each([
    ["en", "We are looking for an engineer who will join our team and work with the product group. You will have the chance to build things that matter for our customers."],
    ["de", "Wir suchen für unser Team in München eine engagierte Fachkraft. Sie arbeiten mit unseren Kunden und sind für die Planung der Projekte verantwortlich, die bei uns auf hohem Niveau stattfinden."],
    ["fr", "Nous recherchons pour notre équipe un ingénieur. Vous travaillerez avec les clients et serez responsable des projets dans une entreprise où votre rôle sera essentiel pour la croissance."],
    ["es", "Buscamos una persona para nuestro equipo de ventas en Madrid. Trabajarás con los clientes y serás responsable de las operaciones del día a día que son clave para el negocio."],
  ])("%s", (lang, text) => expect(detectLanguage(text)).toBe(lang));

  it("says nothing for text that's too short", () => {
    expect(detectLanguage("Backend Engineer")).toBeNull();
  });

  it("reads the languages a CV lists, by name in several languages", () => {
    expect(cvLanguages([{ language: "German", proficiency: "C1" }, { language: "Français" }, { language: "English (native)" }]).sort()).toEqual(["de", "en", "fr"]);
    expect(cvLanguages(undefined)).toEqual([]);
  });

  it("a candidate always has English, plus listed and written languages", () => {
    expect(candidateLanguages([{ language: "Spanish" }], "")).toEqual(["en", "es"]);
    const germanCv = "Erfahrung als Entwickler bei der Firma. Ich habe mit dem Team die Plattform für unsere Kunden aufgebaut und bin für die Wartung zuständig, die bei uns sehr wichtig ist und die wir mit Sorgfalt machen.";
    expect(candidateLanguages([], germanCv)).toEqual(["de", "en"]);
  });
});

describe("SmartRecruiters adapter", () => {
  it("builds the posting from its detail", () => {
    const job = normalizeSrPosting(
      {
        id: "744000164784508",
        name: " Werkstudent Vertrieb ",
        releasedDate: "2026-12-02T12:24:11.947Z",
        location: { city: "Lohr am Main", region: "BY", country: "de", remote: false, hybrid: true, fullLocation: "Lohr am Main, BY, Germany" },
        function: { label: "Sales" },
        typeOfEmployment: { id: "permanent", label: "Full-time" },
        postingUrl: "https://jobs.smartrecruiters.com/BoschGroup/744000164784508-werkstudent",
        applyUrl: "https://jobs.smartrecruiters.com/BoschGroup/744000164784508-werkstudent?oga=true",
        language: { code: "de" },
        jobAd: {
          sections: {
            companyDescription: { title: "Unternehmensbeschreibung", text: "<p>Bosch</p>" },
            jobDescription: { title: "Stellenbeschreibung", text: "<ul><li>Verkaufen</li></ul>" },
            videos: { title: "Videos", text: "" },
          },
        },
      },
      "BoschGroup",
    );
    expect(job).toMatchObject({
      externalId: "744000164784508",
      title: "Werkstudent Vertrieb",
      employmentType: "internship",
      workplaceType: "hybrid",
      countryCodes: ["DE"],
      language: "de",
      department: "Sales",
      applyUrl: "https://jobs.smartrecruiters.com/BoschGroup/744000164784508-werkstudent?oga=true",
    });
    expect(job.descriptionHtml).toBe("<h3>Unternehmensbeschreibung</h3><p>Bosch</p><h3>Stellenbeschreibung</h3><ul><li>Verkaufen</li></ul>");
  });
});

describe("USAJOBS adapter", () => {
  it("maps pay intervals", () => {
    expect(usajobsPeriod("PA")).toBe("year");
    expect(usajobsPeriod("Per Hour")).toBe("hour");
    expect(usajobsPeriod("WC")).toBeNull();
  });

  it("builds an announcement, with the agency as the employer", () => {
    const job = normalizeUsajobsItem({
      MatchedObjectId: "812345600",
      MatchedObjectDescriptor: {
        PositionID: "VA-25-1234",
        PositionTitle: "Registered Nurse (Med/Surg)",
        PositionURI: "https://www.usajobs.gov:443/job/812345600",
        ApplyURI: ["https://www.usajobs.gov:443/job/812345600/apply"],
        PositionLocationDisplay: "Denver, Colorado",
        PositionLocation: [{ LocationName: "Denver, Colorado", CountryCode: "United States", CityName: "Denver, Colorado" }],
        OrganizationName: "Veterans Health Administration",
        DepartmentName: "Department of Veterans Affairs",
        PositionSchedule: [{ Name: "Full-time" }],
        QualificationSummary: "Active RN license.\n\nOne year of experience.",
        PositionRemuneration: [{ MinimumRange: "79000.0", MaximumRange: "124000.0", RateIntervalCode: "PA" }],
        PublicationStartDate: "2026-11-30T00:00:00.0000",
        UserArea: { Details: { JobSummary: "Care for <Veterans>.", MajorDuties: ["Assess patients", "Give medication"], TeleworkEligible: false } },
      },
    });
    expect(job).toMatchObject({
      externalId: "VA-25-1234",
      companyName: "Veterans Health Administration",
      department: "Department of Veterans Affairs",
      employmentType: "full_time",
      workplaceType: "onsite",
      countryCodes: ["US"],
      salaryMin: 79000,
      salaryMax: 124000,
      salaryCurrency: "USD",
      salaryPeriod: "year",
      applyUrl: "https://www.usajobs.gov:443/job/812345600/apply",
      language: "en",
    });
    expect(job!.descriptionHtml).toContain("<h3>Summary</h3><p>Care for &lt;Veterans&gt;.</p>");
    expect(job!.descriptionHtml).toContain("<li>Assess patients</li>");
    expect(job!.descriptionHtml).toContain("<p>Active RN license.</p><p>One year of experience.</p>");
  });

  it("skips announcements without a title or link", () => {
    expect(normalizeUsajobsItem({ MatchedObjectDescriptor: { PositionID: "x" } })).toBeNull();
  });

  it("keeps only announcements the public can apply to", () => {
    const withPaths = (HiringPath?: string[]): UsajobsItem => ({
      MatchedObjectDescriptor: {
        PositionID: "x",
        PositionTitle: "Program Analyst",
        PositionURI: "https://www.usajobs.gov/job/1",
        UserArea: { Details: { HiringPath } },
      },
    });
    expect(isOpenToPublic(withPaths(["public", "vet"]))).toBe(true);
    expect(isOpenToPublic(withPaths(undefined))).toBe(true);
    expect(isOpenToPublic(withPaths(["fed-competitive", "mspouse"]))).toBe(false);
    expect(normalizeUsajobsItem(withPaths(["fed-internal-search"]))).toBeNull();
    expect(normalizeUsajobsItem(withPaths(["public"]))).not.toBeNull();
  });
});

describe("internship detection", () => {
  it("finds internships by whole word, not inside other words", async () => {
    const { normalizeEmploymentType } = await import("../../src/services/jobs/sources/common");
    expect(normalizeEmploymentType("Full-time", "International Sales Manager")).toBe("full_time");
    expect(normalizeEmploymentType(null, "Internal Audit Lead")).toBeNull();
    expect(normalizeEmploymentType("Full-time", "Software Engineering Intern")).toBe("internship");
    expect(normalizeEmploymentType("Intern")).toBe("internship");
    expect(normalizeEmploymentType(null, "Praktikum Marketing")).toBe("internship");
  });
});

describe("SmartRecruiters locations", () => {
  it("closes the gap a blank region leaves", () => {
    const job = normalizeSrPosting({ id: "1", name: "Procurement Manager", location: { city: "Dublin", country: "ie", fullLocation: "Dublin, , Ireland" } }, "Acme");
    expect(job.locationText).toBe("Dublin, Ireland");
    expect(job.countryCodes).toEqual(["IE"]);
  });
});

describe("USAJOBS schedules", () => {
  it("reads the schedule code when the name is blank", () => {
    const job = normalizeUsajobsItem({
      MatchedObjectDescriptor: { PositionID: "A1", PositionTitle: "Program Analyst", PositionURI: "https://www.usajobs.gov/job/1", PositionSchedule: [{ Name: "", Code: "1" }] },
    });
    expect(job!.employmentType).toBe("full_time");
  });
});
