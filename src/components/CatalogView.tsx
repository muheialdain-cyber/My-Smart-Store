import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Store, Image as ImageIcon, X, Tag } from 'lucide-react';
import { CatalogItem, Customer } from '../types';
import { apiFetch, fmtSar, fmtYer } from '../api';

interface Props {
  onGlobalRefresh: () => void;
}

export default function CatalogView({ onGlobalRefresh }: Props) {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [suppliers, setSuppliers] = useState<Customer[]>([]);
  const [filterCat, setFilterCat] = useState('الكل');
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({
    title: '',
    category: 'أدوات منزلية',
    supplier_name: '',
    supplier_phone: '',
    sku: '',
    cost_sar: '',
    sell_sar: '',
    keywords: '',
  });
  const [file, setFile] = useState<File | null>(null);

  async function load() {
    const [catList, supList] = await Promise.all([
      apiFetch<CatalogItem[]>('/api/catalog'),
      apiFetch<Customer[]>('/api/chats?type=supplier'),
    ]);
    setItems(catList);
    setSuppliers(supList);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v));
    if (file) fd.append('image', file);
    await apiFetch('/api/catalog', { method: 'POST', body: fd });
    setShowAdd(false);
    setForm({
      title: '',
      category: 'أدوات منزلية',
      supplier_name: '',
      supplier_phone: '',
      sku: '',
      cost_sar: '',
      sell_sar: '',
      keywords: '',
    });
    setFile(null);
    await load();
    onGlobalRefresh();
  }

  async function handleDelete(id: number) {
    await apiFetch(`/api/catalog/${id}`, { method: 'DELETE' });
    await load();
    onGlobalRefresh();
  }

  const categories = ['الكل', 'أدوات منزلية', 'أدوات تجميل', 'عطور وعناية', 'أخرى'];
  const filtered = items.filter((i) => {
    if (filterCat !== 'الكل' && i.category !== filterCat) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        i.title.toLowerCase().includes(q) ||
        i.supplier_name.toLowerCase().includes(q) ||
        i.sku.toLowerCase().includes(q) ||
        i.keywords.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">كتالوج التجار المحليين (أدوات منزلية وتجميل)</h1>
          <p className="text-xs text-slate-500">
            أضيفي منتجات تجارك هنا مع الصورة والسعر والكلمات المفتاحية ليتمكن بوت الواتساب من التعرف عليها وتسعيرها تلقائياً للزبونات!
          </p>
        </div>
        <button
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-sm cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          إضافة منتج تاجر جديد
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {categories.map((cat) => (
          <button
            key={cat}
            onClick={() => setFilterCat(cat)}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
              filterCat === cat
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {cat}
          </button>
        ))}
        <input
          type="text"
          placeholder="بحث بالاسم أو التاجر أو الكود..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mr-auto rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs w-64 focus:outline-none focus:ring-2 focus:ring-rose-500"
        />
      </div>

      {/* Products Grid */}
      {filtered.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-200 p-12 text-center">
          <Store className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <p className="text-sm font-bold text-slate-600">لا توجد منتجات مضافة في كتالوج التجار بعد</p>
          <p className="text-xs text-slate-400 mt-1">
            أضيفي منتجات تجار الأدوات المنزلية والتجميل هنا ليتمكن المتجر من تسعيرها وإضافتها لطلبات الزبونات بسهولة
          </p>
          <button
            onClick={() => setShowAdd(true)}
            className="mt-4 inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة أول منتج
          </button>
        </div>
      ) : (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map((item) => {
          const profitSar = Number((item.sell_sar - item.cost_sar).toFixed(2));
          return (
            <div key={item.id} className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
              <div className="h-40 bg-gradient-to-br from-rose-50 to-purple-50 relative flex items-center justify-center">
                {item.image_url ? (
                  <img src={item.image_url} alt={item.title} className="w-full h-full object-cover" />
                ) : (
                  <Store className="w-12 h-12 text-rose-200" />
                )}
                <span className="absolute top-2.5 right-2.5 bg-white/90 backdrop-blur text-slate-800 text-[11px] font-bold px-2.5 py-0.5 rounded-full shadow-xs">
                  {item.category}
                </span>
                {item.sku && (
                  <span className="absolute bottom-2.5 left-2.5 bg-slate-900/80 text-white text-[10px] font-mono px-2 py-0.5 rounded-md">
                    {item.sku}
                  </span>
                )}
              </div>

              <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                <div>
                  <h3 className="font-bold text-sm text-slate-900">{item.title}</h3>
                  <div className="text-xs text-purple-700 font-semibold mt-0.5">🏪 {item.supplier_name}</div>
                  {item.keywords && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {item.keywords.split(',').slice(0, 4).map((kw) => (
                        <span key={kw} className="inline-flex items-center gap-0.5 text-[10px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">
                          <Tag className="w-2.5 h-2.5" />
                          {kw.trim()}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-end justify-between">
                  <div>
                    <div className="text-[11px] text-slate-400">سعر البيع للزبونة</div>
                    <div className="text-base font-extrabold text-slate-900">{fmtSar(item.sell_sar)}</div>
                    <div className="text-xs font-bold text-rose-600">{fmtYer(item.sell_yer)}</div>
                    <div className="text-[11px] text-emerald-600 font-bold mt-0.5">
                      التكلفة: {fmtSar(item.cost_sar)} • الربح: +{fmtSar(profitSar)}
                    </div>
                  </div>
                  <button
                    onClick={() => handleDelete(item.id)}
                    className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      )}

      {/* Add Catalog Item Modal */}
      {showAdd && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-extrabold text-slate-900">إضافة منتج تاجر محلي للكتالوج</h3>
              <button onClick={() => setShowAdd(false)} className="cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleAdd} className="space-y-3">
              <input
                required
                placeholder="اسم المنتج (مثلاً: طقم قدور جرانيت 10 قطع)"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="أدوات منزلية">أدوات منزلية</option>
                  <option value="أدوات تجميل">أدوات تجميل</option>
                  <option value="عطور وعناية">عطور وعناية</option>
                  <option value="أخرى">أخرى</option>
                </select>
                <input
                  placeholder="كود SKU (اختياري)"
                  value={form.sku}
                  onChange={(e) => setForm({ ...form, sku: e.target.value })}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              {suppliers.length > 0 && (
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const sup = suppliers.find((s) => String(s.id) === e.target.value);
                    if (sup) {
                      setForm({ ...form, supplier_name: sup.name, supplier_phone: sup.phone });
                    }
                  }}
                  className="w-full rounded-xl border border-purple-200 bg-purple-50/50 px-3 py-2 text-xs font-bold text-purple-900"
                >
                  <option value="">🏪 اختيار سريع من التجار المصنّفين في واتساب...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.phone})
                    </option>
                  ))}
                </select>
              )}
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  placeholder="اسم التاجر / المورد"
                  value={form.supplier_name}
                  onChange={(e) => setForm({ ...form, supplier_name: e.target.value })}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
                <input
                  placeholder="رقم واتساب التاجر"
                  value={form.supplier_phone}
                  onChange={(e) => setForm({ ...form, supplier_phone: e.target.value })}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  type="number"
                  step="0.01"
                  placeholder="سعر الشراء من التاجر (ر.س)"
                  value={form.cost_sar}
                  onChange={(e) => setForm({ ...form, cost_sar: e.target.value })}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
                <input
                  required
                  type="number"
                  step="0.01"
                  placeholder="سعر البيع للزبونة (ر.س)"
                  value={form.sell_sar}
                  onChange={(e) => setForm({ ...form, sell_sar: e.target.value })}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <input
                placeholder="كلمات مفتاحية للبحث الذكي (مفصولة بفاصلة: قدر,مطبخ,جرانيت)"
                value={form.keywords}
                onChange={(e) => setForm({ ...form, keywords: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
              <label className="flex items-center gap-2 border border-dashed border-slate-300 rounded-xl p-3 text-xs text-slate-600 cursor-pointer">
                <ImageIcon className="w-4 h-4 text-rose-500" />
                <span>{file ? file.name : 'صورة المنتج (اختياري)'}</span>
                <input type="file" accept="image/*" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
              </label>
              <button type="submit" className="w-full bg-rose-600 text-white py-2.5 rounded-xl font-bold text-sm cursor-pointer">
                حفظ في الكتالوج
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
