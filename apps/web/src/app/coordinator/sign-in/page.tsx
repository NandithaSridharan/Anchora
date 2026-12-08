import { redirect } from "next/navigation";

export default function CoordinatorSignInRedirect() {
  redirect("/login?role=coordinator");
}
