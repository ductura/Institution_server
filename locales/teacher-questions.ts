// PITANJA-ZA-NASTAVNIKA-BEZ-AI (server/teacher-questions): the templates of the questions
// suggested to a teacher, one per kind. {quote} is a sentence of the work, {term} a word of
// it, {heading} a section title. A question is about the content only: never about who
// wrote it, never a mark (Ductus PRODUCT §5).
export const teacherQuestionsHr = {
  unsourcedResearch:
    "U radu piše: „{quote}” Na koja se istraživanja to odnosi i gdje ste ih pročitali?",
  unsourcedNumber: "U radu piše: „{quote}” Odakle je taj podatak i kako biste ga provjerili?",
  absoluteClaim:
    "U radu piše: „{quote}” Vrijedi li to bez iznimke? Možete li navesti slučaj u kojem ne bi vrijedilo?",
  conclusionStep:
    "U radu piše: „{quote}” Kako ste do tog zaključka došli iz onoga što mu prethodi?",
  undefinedTerm: "Pojam „{term}” u radu se često javlja. Kako biste ga definirali svojim riječima?",
  newInConclusion:
    "Pojam „{term}” prvi se put javlja u zaključku. Kako je povezan s onim što ste prije pokazali?",
  thinSection:
    "Dio „{heading}” znatno je kraći od ostalih. Što biste u njemu dodali da je imao više prostora?",
} as const;
