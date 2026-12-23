import type { WithActor } from "../index.ts";

/**
 * SRV-V17-TEMPLATE-ADMIN: the work template of an institution, one per work type; a version
 * is only ever added. The database decides who may (an administrator of the institution) and
 * raises ZD401, ZD403, ZD409 and ZD422; they are not caught here, the HTTP edge maps them.
 * Nothing in this port comes from the caller but the session token, the work type and the
 * fields of the version.
 */

export type WorkTemplateTitleField = "title" | "author" | "mentor" | "course" | "date";

export type WorkTemplateSection = { title: string; hint: string };

export type WorkTemplateVersion<Style = "fpzg"> = {
  version: number;
  effectiveFrom: string;
  titlePage: WorkTemplateTitleField[];
  sections: WorkTemplateSection[];
  citationStyle: Style;
};

export type WorkTemplateContent<Style = "fpzg"> = {
  titlePage: readonly WorkTemplateTitleField[];
  sections: readonly WorkTemplateSection[];
  citationStyle: Style;
};

/** ARH-E5: the style a version chose; null leaves it to the institution's setting. */
export type ChosenCitationStyle = string | null;

type VersionRow<Style> = Omit<WorkTemplateVersion<Style>, "effectiveFrom"> & { createdAt: Date };

const COLUMNS = `version, title_page AS "titlePage", sections, citation_style AS "citationStyle",
                 created_at AS "createdAt"`;
const READ = `SELECT ${COLUMNS} FROM app.read_work_template($1)`;
const READ_STYLED = `SELECT ${COLUMNS} FROM app.read_styled_work_template($1)`;
const PUBLISH =
  "SELECT app.publish_work_template($1, $2::integer, $3::jsonb, $4::jsonb, $5) AS version";
const PUBLISH_STYLED =
  "SELECT app.publish_styled_work_template($1, $2::integer, $3::jsonb, $4::jsonb, $5) AS version";

export function createWorkTemplate(withActor: WithActor) {
  function read<Style>(
    sql: string,
    token: string,
    workType: string,
  ): Promise<WorkTemplateVersion<Style>[]> {
    return withActor(token, async (tx) => {
      const { rows } = await tx.query<VersionRow<Style>>(sql, [workType]);
      return rows.map((row, index) => {
        if (row.version !== index + 1 || !(row.createdAt instanceof Date)) {
          throw new Error("invalid work template chain");
        }
        return {
          version: row.version,
          effectiveFrom: row.createdAt.toISOString(),
          titlePage: row.titlePage,
          sections: row.sections,
          citationStyle: row.citationStyle,
        };
      });
    });
  }

  function append(
    sql: string,
    token: string,
    workType: string,
    expectedVersion: number,
    content: WorkTemplateContent<ChosenCitationStyle>,
  ): Promise<number> {
    return withActor(token, async (tx) => {
      const { rows } = await tx.query<{ version: number }>(sql, [
        workType,
        expectedVersion,
        JSON.stringify(content.titlePage),
        JSON.stringify(content.sections),
        content.citationStyle,
      ]);
      const version = rows[0]?.version;
      if (rows.length !== 1 || version !== expectedVersion + 1) {
        throw new Error("invalid published work template version");
      }
      return version;
    });
  }

  return {
    /** The versions of one work type of the own institution in ascending order; an administrator only. */
    versions(token: string, workType: string): Promise<WorkTemplateVersion[]> {
      return read<"fpzg">(READ, token, workType);
    },
    /** The same versions with the style each one chose. */
    styledVersions(
      token: string,
      workType: string,
    ): Promise<WorkTemplateVersion<ChosenCitationStyle>[]> {
      return read<ChosenCitationStyle>(READ_STYLED, token, workType);
    },
    /** Adds the next version; the version number is the database's. */
    publish(
      token: string,
      workType: string,
      expectedVersion: number,
      content: WorkTemplateContent,
    ): Promise<number> {
      return append(PUBLISH, token, workType, expectedVersion, content);
    },
    /** Adds the next version with the style it chooses. */
    publishStyled(
      token: string,
      workType: string,
      expectedVersion: number,
      content: WorkTemplateContent<ChosenCitationStyle>,
    ): Promise<number> {
      return append(PUBLISH_STYLED, token, workType, expectedVersion, content);
    },
  };
}

export type WorkTemplate = ReturnType<typeof createWorkTemplate>;
