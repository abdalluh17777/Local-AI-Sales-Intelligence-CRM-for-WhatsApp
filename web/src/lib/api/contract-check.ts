// Compile-time drift check between the hand-written contract (./contract.ts) and the API's generated schema
// (./types.gen.ts, from api/openapi.json via `npm run gen:api`). If the API changes one of these shapes,
// `npm run typecheck` fails on the line below: update contract.ts, or move the feature to the generated type.
// Responses: generated → contract must be assignable (what the UI reads exists).
// Requests:  contract → generated must be assignable (what the UI sends is accepted).

import type * as C from "./contract";
import type { components } from "./types.gen";

type S = components["schemas"];
type Assignable<A, B> = [A] extends [B] ? true : false;
type Check<T extends true> = T;

export type ContractChecks = [
  Check<Assignable<S["HealthOut"], C.Health>>,
  Check<Assignable<S["AuthStatusOut"], C.AuthStatus>>,
  Check<Assignable<S["UserOut"], C.User>>,
  Check<Assignable<S["UserEnvelope"], C.UserResponse>>,
  Check<Assignable<S["MeOut"], C.MeResponse>>,
  Check<Assignable<S["ShiftOut"], C.Shift>>,
  Check<Assignable<S["CurrentShiftOut"], C.CurrentShiftResponse>>,
  Check<Assignable<S["NotificationOut"], C.Notification>>,
  Check<Assignable<S["NotificationPage"], C.NotificationList>>,
  Check<Assignable<S["SearchCompany"], C.CompanyHit>>,
  Check<Assignable<S["SearchContact"], C.ContactHit>>,
  Check<Assignable<S["SearchMessage"], C.MessageHit>>,
  Check<Assignable<C.LoginRequest, S["LoginIn"]>>,
  Check<Assignable<C.BootstrapRequest, S["BootstrapIn"]>>,
  Check<Assignable<C.CreateUserRequest, S["UserCreateIn"]>>,
  Check<Assignable<C.UpdateUserRequest, S["UserPatchIn"]>>,
  Check<Assignable<C.EndShiftRequest, S["ShiftEndIn"]>>,
];
