// Categories a crop can belong to.
export type CropCategory =
  "Fruit" | "Vegetable" | "Rice & Grain" | "Fish" | "Honey & Dairy" | "Spice";

// Shape of one document in the `crops` collection.
export interface ICrop {
  name: string;
  category: CropCategory;
  image: string;
  season: string;
  description: string;
  isActive: boolean;
  createdAt: Date;
}
