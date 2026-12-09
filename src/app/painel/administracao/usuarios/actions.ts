"use server";

import { revalidatePath } from "next/cache";
import { requireViewer } from "@/lib/viewer";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function createUser(formData: FormData) {
  const viewer = await requireViewer();
  if (!viewer.isAdmin) return;

  const fullName = String(formData.get("fullName") ?? "").trim();
  const roleLabel = String(formData.get("roleLabel") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  // Quantities-only (maître): no R$ anywhere, enforced by the database; never admin, never edits.
  const quantitiesOnly = formData.get("quantitiesOnly") === "on";
  const isAdmin = !quantitiesOnly && formData.get("isAdmin") === "on";
  const allUnits = formData.get("allUnits") === "on";
  const unitIds = formData.getAll("units").map(String);
  const editUnitIds = new Set(formData.getAll("editUnits").map(String));

  if (!fullName || !roleLabel || !email || password.length < 8) return;

  const admin = createAdminClient();

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !created?.user) {
    console.error("createUser: falha ao criar usuário no Supabase Auth", error);
    return;
  }

  const newUserId = created.user.id;

  const { error: profileError } = await admin.from("profiles").insert({
    id: newUserId,
    full_name: fullName,
    role_label: roleLabel,
    is_admin: isAdmin,
    all_units: allUnits,
    sees_values: !quantitiesOnly,
  });
  if (profileError) {
    console.error("createUser: falha ao criar perfil", profileError);
    return;
  }

  if (!allUnits && unitIds.length) {
    await admin.from("profile_units").insert(
      unitIds.map((unitId) => ({
        profile_id: newUserId,
        unit_id: unitId,
        can_edit: !quantitiesOnly && editUnitIds.has(unitId),
      })),
    );
  }

  await admin.from("audit_log").insert({
    actor_id: viewer.userId,
    unit_id: null,
    ref_month: null,
    entity_type: "user",
    entity_id: newUserId,
    field_name: "Novo usuário",
    old_value: null,
    new_value: `${fullName} (${roleLabel})${quantitiesOnly ? " [só quantidades]" : ""}`,
  });

  revalidatePath("/painel/administracao/usuarios");
}

export async function updateUserPermissions(formData: FormData) {
  const viewer = await requireViewer();
  if (!viewer.isAdmin) return;

  const userId = String(formData.get("userId") ?? "");
  const fullName = String(formData.get("fullName") ?? "").trim();
  const roleLabel = String(formData.get("roleLabel") ?? "").trim();
  // Quantities-only (maître): no R$ anywhere, enforced by the database; never admin, never edits.
  const quantitiesOnly = formData.get("quantitiesOnly") === "on";
  const isAdmin = !quantitiesOnly && formData.get("isAdmin") === "on";
  const allUnits = formData.get("allUnits") === "on";
  const active = formData.get("active") === "on";
  const unitIds = formData.getAll("units").map(String);
  const editUnitIds = new Set(formData.getAll("editUnits").map(String));
  if (!userId || !fullName || !roleLabel) return;

  const admin = createAdminClient();

  const { data: before } = await admin
    .from("profiles")
    .select("full_name, role_label, is_admin, active, sees_values")
    .eq("id", userId)
    .maybeSingle();

  await admin
    .from("profiles")
    .update({
      full_name: fullName,
      role_label: roleLabel,
      is_admin: isAdmin,
      all_units: allUnits,
      active,
      sees_values: !quantitiesOnly,
    })
    .eq("id", userId);

  await admin.from("profile_units").delete().eq("profile_id", userId);
  if (!allUnits && unitIds.length) {
    await admin.from("profile_units").insert(
      unitIds.map((unitId) => ({
        profile_id: userId,
        unit_id: unitId,
        can_edit: !quantitiesOnly && editUnitIds.has(unitId),
      })),
    );
  }

  if (before) {
    await admin.from("audit_log").insert({
      actor_id: viewer.userId,
      unit_id: null,
      ref_month: null,
      entity_type: "user",
      entity_id: userId,
      field_name: `Usuário: ${fullName}`,
      old_value: `${before.role_label}${before.is_admin ? " [admin]" : ""}${!before.sees_values ? " [só quantidades]" : ""}${!before.active ? " [inativo]" : ""}`,
      new_value: `${roleLabel}${isAdmin ? " [admin]" : ""}${quantitiesOnly ? " [só quantidades]" : ""}${!active ? " [inativo]" : ""}`,
    });
  }

  revalidatePath("/painel/administracao/usuarios");
}

/**
 * Deletes a user who never left a trace (e.g. one created with the wrong e-mail). Users with
 * history (audit log, goals, sales) are only deactivated, so the history keeps its authors.
 */
export async function deleteUser(formData: FormData) {
  const viewer = await requireViewer();
  if (!viewer.isAdmin) return;

  const userId = String(formData.get("userId") ?? "");
  if (!userId || userId === viewer.userId) return;

  // Asked as the signed-in admin: the function answers only to admins.
  const supabase = await createClient();
  const { data: withHistory, error: historyError } = await supabase.rpc("app_users_with_history");
  if (historyError || (withHistory ?? []).includes(userId)) return;

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("full_name, role_label")
    .eq("id", userId)
    .maybeSingle();

  // Removing the login also removes the profile and its units (cascade).
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) {
    console.error("deleteUser: falha ao excluir usuário no Supabase Auth", error);
    return;
  }

  await admin.from("audit_log").insert({
    actor_id: viewer.userId,
    unit_id: null,
    ref_month: null,
    entity_type: "user",
    entity_id: userId,
    field_name: "Usuário excluído",
    old_value: profile ? `${profile.full_name} (${profile.role_label})` : null,
    new_value: null,
  });

  revalidatePath("/painel/administracao/usuarios");
}
