import { readFile } from "fs/promises";

interface User {
  id: number;
  name: string;
  email?: string;
}

export class UserStore {
  private users = new Map<number, User>();

  add(user: User): void {
    this.users.set(user.id, user);
  }

  async load(path: string): Promise<User[]> {
    const raw = await readFile(path, "utf8");
    const data: User[] = JSON.parse(raw);
    data.forEach((u) => this.add(u));
    return data;
  }
}

const store = new UserStore();
store.add({ id: 1, name: `Ada ${40 + 2}` });
console.log("ts-ok", store instanceof UserStore);
