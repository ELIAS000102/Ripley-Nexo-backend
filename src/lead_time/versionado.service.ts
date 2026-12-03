import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import type { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import type { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { falloSupabase } from '../nucleo/supabase/errores.js';
import { leerTodo } from '../nucleo/supabase/leer-todo.js';

/**
 * El nombre con el que se guarda la versión base (la regular). Hay una sola
 * por grupo y no cambia de nombre al actualizarse; lo que se enseña depende del
 * país —ver `nombreBase`—, pero en la base de datos es siempre este.
 */
const NOMBRE_VALLE = 'Valle';

/** Cómo llama cada país a la versión base: en Perú es "Regular"; en Chile, "Valle" */
export const nombreBase = (pais: string) => (pais === 'PE' ? 'Regular' : 'Valle');

/** Los nombres que no puede llevar un evento: son los de la versión base */
const NOMBRES_DE_LA_BASE = ['valle', 'regular'];

/**
 * El tipo con el que nace una carga mientras se guarda su detalle. Quien lee
 * la vigente filtra por 'regular' o 'evento', así que una carga a medias nunca
 * se ve: solo pasa a su tipo cuando su detalle ya está entero.
 */
const TIPO_CARGANDO = 'cargando';

/** 23514: la base todavía no acepta 'cargando' (su SQL es de antes) */
const esRestriccion = (e: { code?: string; message?: string } | null) =>
  Boolean(e) && (e!.code === '23514' || /check constraint/i.test(e!.message ?? ''));

/**
 * El grupo al que pertenece todo lo que se carga: su id, su país y, en las
 * matrices, su estructura (sus etapas; `null` es la de siempre).
 */
export interface GrupoRef {
  id: string;
  pais: string;
  etapas?: readonly string[] | null;
}

/**
 * La estructura con la que se lee una versión: la que guardó al cargarse o,
 * si es de antes de guardarla, la que tiene hoy su grupo. `null`: la de siempre.
 */
type Estructura = readonly string[] | null;

/**
 * Qué versión: la base (regular), que es una sola, o la de un evento temporal
 * por su nombre ("Cyber", "Navidad"…). De eventos puede haber varios.
 */
export type MallaElegida = { tipo: 'regular' } | { tipo: 'evento'; nombre: string };

/** Desde cuándo y hasta cuándo vale un evento en un código, ambos incluidos */
export interface VigenciaTienda {
  codigo: string;
  desde: string;
  hasta: string;
}

interface FilaCabecera {
  id: string;
  pais: string;
  tipo: string;
  nombre: string | null;
  archivo: string | null;
  avisos: string[] | null;
  /** Solo matrices, y solo las cargadas desde que se guarda */
  etapas?: string[] | null;
  cargado_por: string | null;
  cargado_en: string;
  [conteo: string]: unknown;
}

/** Lo que devuelve leer un Excel: lo leído, los avisos y los errores */
export interface Lectura<Item> {
  items: Item[];
  avisos: string[];
  errores: string[];
}

/**
 * Lo que distingue a una matriz de una malla: sus tablas, cómo se lee y
 * escribe su Excel, cómo se guarda cada fila y cómo se interpreta.
 */
interface DefinicionVersionado<Item extends { codigo: string }, Interpretado, P extends string> {
  tabla: string;
  tablaDetalle: string;
  tablaVigencias: string;
  /** La columna de la cabecera con cuántos códigos trae, y la clave con la que se devuelven */
  plural: P;
  /** Las columnas de la tabla de detalle, sin version_id */
  camposDetalle: string;
  /** "matriz" o "malla", para los mensajes */
  cosa: string;
  /** "tienda" u "OPL", para los mensajes */
  unidad: string;
  aFila(item: Item): Record<string, unknown>;
  deFila(fila: Record<string, unknown>): Item;
  /** La estructura solo la usan las matrices; las mallas la ignoran */
  leer(contenido: Buffer, estructura: Estructura): Promise<Lectura<Item>>;
  plantilla(items: Item[] | undefined, estructura: Estructura): Promise<Buffer>;
  interpretar(item: Item, estructura: Estructura): Interpretado;
  /**
   * Cómo se encuentra un código pedido entre los de la versión. Por defecto,
   * tal cual; las mallas aceptan también la OPL sola si tiene un solo flujo.
   */
  buscar?(items: Item[], codigo: string): Item | undefined;
}

/** Los datos de una carga, sin lo que trae dentro */
export interface CabeceraVersion {
  id: string;
  pais: string;
  tipo: string;
  nombre: string;
  archivo: string | null;
  avisos: string[];
  /** Solo matrices con estructura: las etapas con las que se lee */
  etapas?: string[];
  cargadoPor: string | null;
  cargadoEn: string;
}

/**
 * Lo común a las matrices y a las mallas, siempre dentro de un **grupo**: cada
 * carga es una **versión nueva**, completa, y la vigente es la última de su
 * grupo, tipo y nombre. Las anteriores se quedan como historial, así que cargar
 * una mal no borra la buena —se vuelve a subir la anterior y listo—.
 *
 * La base (Valle en Chile, Regular en Perú) es una sola por grupo y se
 * actualiza cada cierto tiempo con el mismo nombre. Las de eventos tienen cada
 * una su nombre, y en cada código valen entre unas fechas: su **vigencia**,
 * que se guarda aparte de las cargas para que volver a subir el Excel de un
 * evento no la borre. Qué fecha mira la vigencia lo decide quien la usa.
 */
export abstract class VersionadoLeadtime<Item extends { codigo: string }, Interpretado, P extends string> {
  protected readonly logger: Logger;

  protected constructor(
    protected readonly supabase: SupabaseService,
    protected readonly auditoria: ContextoPeticion,
    protected readonly def: DefinicionVersionado<Item, Interpretado, P>,
  ) {
    this.logger = new Logger(new.target.name);
  }

  /** "la matriz Valle", "la malla del evento "Cyber"", para los mensajes */
  protected llamada(m: MallaElegida, pais: string) {
    return m.tipo === 'regular'
      ? `la ${this.def.cosa} ${nombreBase(pais)}`
      : `la ${this.def.cosa} del evento "${m.nombre}"`;
  }

  /** La plantilla vacía, o con la versión vigente dentro para corregirla */
  async plantilla(grupo: GrupoRef, conDatos = false, pedida: MallaElegida = { tipo: 'regular' }): Promise<Buffer> {
    if (!conDatos) return this.def.plantilla(undefined, grupo.etapas ?? null);
    const malla = await this.conNombreGuardado(grupo, pedida);
    const vigente = await this.vigente(grupo, malla);
    if (!vigente) throw new NotFoundException(`No hay ${this.llamada(malla, grupo.pais)} cargada en este grupo.`);
    return this.def.plantilla(vigente.items, this.estructuraDe(grupo, vigente.cabecera));
  }

  /**
   * Lee el Excel y, si no tiene errores, lo guarda como la versión vigente.
   *
   * Con un solo error no se guarda nada y se devuelven todos —hasta cincuenta—
   * con su fila, para corregirlos de una vez.
   *
   * Con `vigencia` (solo eventos), todos los códigos del archivo quedan con
   * ella. Se valida **antes** de guardar: si se pisa con otro evento no se
   * guarda nada, en vez de dejar la versión nueva con la vigencia vieja.
   *
   * La cabecera nace como 'cargando' y pasa a su tipo cuando su detalle está
   * entero: quien lee la vigente mientras tanto sigue viendo la anterior.
   */
  async cargar(
    contenido: Buffer,
    archivo: string,
    grupo: GrupoRef,
    usuario: UsuarioAutenticado,
    malla: MallaElegida = { tipo: 'regular' },
    vigencia?: { desde: string; hasta: string },
  ) {
    const elegida = await this.conNombreGuardado(grupo, malla);
    if (vigencia && elegida.tipo !== 'evento')
      throw new BadRequestException('La vigencia es de los eventos: la base vale siempre que no haya un evento.');
    // Se lee y se guarda con la estructura que tiene hoy el grupo
    const estructura = grupo.etapas?.length ? [...grupo.etapas] : null;
    const lectura = await this.def.leer(contenido, estructura);
    const { plural } = this.def;

    if (lectura.errores.length) {
      throw new BadRequestException({
        message: `La ${this.def.cosa} tiene ${lectura.errores.length} error(es) y no se guardó. Corrígelos y vuelve a cargarla.`,
        errores: lectura.errores,
      });
    }

    const vigencias = vigencia
      ? lectura.items.map((t) => ({ codigo: t.codigo, desde: vigencia.desde, hasta: vigencia.hasta }))
      : null;
    if (vigencias) {
      const errores = await this.erroresDeVigencias(
        grupo,
        elegida,
        vigencias,
        new Set(lectura.items.map((t) => t.codigo)),
      );
      if (errores.length)
        throw new BadRequestException(`La ${this.def.cosa} no se guardó: ${errores.slice(0, 30).join(' ')}`);
    }

    const anterior = await this.cabecera(grupo, elegida);

    const cabecera = {
      grupo_id: grupo.id,
      pais: grupo.pais,
      tipo: TIPO_CARGANDO,
      nombre: nombreDe(elegida),
      archivo: archivo.slice(0, 200),
      [plural]: lectura.items.length,
      avisos: lectura.avisos,
      // Sin estructura no se manda: así carga igual una base sin esa columna
      ...(estructura ? { etapas: estructura } : {}),
      cargado_por: usuario.email ?? 'desconocido',
      cargado_por_id: usuario.id,
    };
    const insertar = (fila: Record<string, unknown>) =>
      this.supabase.admin.from(this.def.tabla).insert(fila).select('id, cargado_en').single();
    let { data: creada, error } = await insertar(cabecera);
    let aMedias = true;
    if (esRestriccion(error)) {
      // La base aún no acepta 'cargando' (falta correr su SQL): se guarda como antes
      this.logger.warn(`${this.def.tabla} no acepta el tipo '${TIPO_CARGANDO}': ejecuta 05-lead-time.sql`);
      ({ data: creada, error } = await insertar({ ...cabecera, tipo: elegida.tipo }));
      aMedias = false;
    }
    if (error) this.fallo(error, `guardar la ${this.def.cosa}`);

    const filas = lectura.items.map((t) => ({ version_id: creada!.id, ...this.def.aFila(t) }));
    const { error: errorDetalle } = await this.supabase.admin.from(this.def.tablaDetalle).insert(filas);
    if (errorDetalle) {
      await this.quitarCarga(creada!.id);
      this.fallo(errorDetalle, `guardar el detalle de la ${this.def.cosa}`);
    }
    if (aMedias) {
      // El detalle ya está entero: recién ahora pasa a ser la vigente
      const { error: errorTipo } = await this.supabase.admin
        .from(this.def.tabla)
        .update({ tipo: elegida.tipo })
        .eq('id', creada!.id);
      if (errorTipo) {
        await this.quitarCarga(creada!.id);
        this.fallo(errorTipo, `guardar la ${this.def.cosa}`);
      }
    }

    const nombre = this.nombreParaVer(elegida, grupo.pais);
    this.auditoria.registrarCambio(
      anterior
        ? {
            grupo: grupo.id,
            [this.def.cosa]: nombre,
            version: anterior.id,
            [plural]: anterior[plural],
            cargadaEn: anterior.cargado_en,
          }
        : null,
      {
        grupo: grupo.id,
        [this.def.cosa]: nombre,
        version: creada!.id,
        pais: grupo.pais,
        [plural]: filas.length,
        archivo,
      },
    );
    this.logger.log(
      `${this.def.cosa} "${nombre}" del grupo ${grupo.id} cargada por ${usuario.email}: ${filas.length} ${plural}`,
    );

    const cargada = {
      id: creada!.id,
      pais: grupo.pais,
      tipo: elegida.tipo,
      nombre,
      [plural]: filas.length,
      codigos: lectura.items.map((t) => t.codigo),
      cargadoEn: creada!.cargado_en,
      avisos: lectura.avisos,
      // Solo si el grupo tiene estructura (undefined no sale en la respuesta)
      etapas: estructura ?? undefined,
    };
    if (!vigencias) return cargada;
    await this.guardarVigencias(grupo, nombre, vigencias, usuario);
    return { ...cargada, vigencia: { desde: vigencia!.desde, hasta: vigencia!.hasta } };
  }

  /**
   * Quita una carga que no llegó a estar entera (su detalle se va con ella).
   * Si ni eso se puede, queda como 'cargando': nunca se ve como vigente.
   */
  private async quitarCarga(id: string) {
    const { error } = await this.supabase.admin.from(this.def.tabla).delete().eq('id', id);
    if (error) this.logger.warn(`No se pudo quitar la carga a medias ${id}: ${error.message}`);
  }

  /**
   * La versión vigente del grupo, interpretada. La de un evento trae además la
   * vigencia de cada código.
   */
  async actual(
    grupo: GrupoRef,
    pedida: MallaElegida = { tipo: 'regular' },
  ): Promise<{
    malla: (CabeceraVersion & Record<P, Array<Interpretado & { vigencia?: VigenciaTienda | null }>>) | null;
  }> {
    const malla = await this.conNombreGuardado(grupo, pedida);
    const vigente = await this.vigente(grupo, malla);
    if (!vigente) return { malla: null };

    const vigencias =
      malla.tipo === 'evento' ? await this.leerVigencias(grupo, nombreDe(malla)) : new Map<string, VigenciaTienda>();
    const estructura = this.estructuraDe(grupo, vigente.cabecera);
    const items = vigente.items.map((t) => ({
      ...this.def.interpretar(t, estructura),
      ...(malla.tipo === 'evento' ? { vigencia: vigencias.get(t.codigo) ?? null } : {}),
    }));
    return {
      malla: { ...this.datosDeCabecera(vigente.cabecera, grupo), [this.def.plural]: items } as CabeceraVersion &
        Record<P, typeof items>,
    };
  }

  /** Un código de la versión vigente (con la estructura de esa versión), o un 404 que dice por qué no está */
  protected async itemVigente(grupo: GrupoRef, codigo: string, pedida: MallaElegida) {
    const malla = await this.conNombreGuardado(grupo, pedida);
    const vigente = await this.vigente(grupo, malla);
    if (!vigente) throw new NotFoundException(`No hay ${this.llamada(malla, grupo.pais)} cargada en este grupo.`);
    const item = this.def.buscar
      ? this.def.buscar(vigente.items, codigo.trim())
      : vigente.items.find((t) => t.codigo === codigo.trim());
    if (!item)
      throw new NotFoundException(`La ${this.def.unidad} ${codigo} no está en ${this.llamada(malla, grupo.pais)}.`);
    return {
      item,
      malla,
      nombre: this.nombreParaVer(malla, grupo.pais),
      estructura: this.estructuraDe(grupo, vigente.cabecera),
    };
  }

  /** Las cargas de una versión, la más reciente primero */
  async historial(grupo: GrupoRef, pedida: MallaElegida = { tipo: 'regular' }) {
    const malla = await this.conNombreGuardado(grupo, pedida);
    const { data, error } = await this.supabase.admin
      .from(this.def.tabla)
      .select(this.camposCabecera())
      .eq('grupo_id', grupo.id)
      .eq('tipo', malla.tipo)
      .eq('nombre', nombreDe(malla))
      .order('cargado_en', { ascending: false })
      .limit(20);
    if (error) this.fallo(error, 'leer el historial');
    return (data as unknown as FilaCabecera[]).map((f) => this.datosDeCabecera(f, grupo));
  }

  /** La última carga de la base, sin su detalle; `null` si no hay */
  async cabeceraBase(grupo: GrupoRef) {
    const f = await this.cabecera(grupo, { tipo: 'regular' });
    return f ? this.datosDeCabecera(f, grupo) : null;
  }

  // ---------- Eventos ----------

  /** Los eventos del grupo, cada uno con su última carga y cuántos códigos tienen vigencia */
  async eventos(grupo: GrupoRef) {
    const { data, error } = await this.supabase.admin
      .from(this.def.tabla)
      .select(this.camposCabecera())
      .eq('grupo_id', grupo.id)
      .eq('tipo', 'evento')
      .order('cargado_en', { ascending: false });
    if (error) this.fallo(error, 'leer los eventos');

    const ultimas = new Map<string, FilaCabecera>();
    for (const f of (data ?? []) as unknown as FilaCabecera[])
      if (f.nombre && !ultimas.has(f.nombre)) ultimas.set(f.nombre, f);

    const vigencias = await this.todasLasVigencias(grupo);
    return [...ultimas.values()]
      .sort((a, b) => (a.nombre ?? '').localeCompare(b.nombre ?? '', 'es'))
      .map((f) => {
        const suyas = vigencias.filter((v) => v.evento === f.nombre);
        return {
          ...this.datosDeCabecera(f, grupo),
          conVigencia: suyas.length,
          desde: suyas.map((v) => v.desde).sort()[0] ?? null,
          hasta:
            suyas
              .map((v) => v.hasta)
              .sort()
              .at(-1) ?? null,
        };
      });
  }

  /** La vigencia de cada código en un evento */
  async vigencias(grupo: GrupoRef, evento: string) {
    const elegida = await this.conNombreGuardado(grupo, { tipo: 'evento', nombre: evento });
    return { evento: nombreDe(elegida), vigencias: [...(await this.leerVigencias(grupo, nombreDe(elegida))).values()] };
  }

  /**
   * Guarda la vigencia de los códigos de un evento, entera.
   *
   * Un código solo puede estar en un evento a la vez dentro del grupo: si dos
   * se pisaran en un día, no se sabría con cuál calcular. Los códigos tienen
   * que estar en la versión vigente del evento, y cada rango ir de una fecha a
   * otra igual o posterior.
   */
  async guardarVigencias(grupo: GrupoRef, evento: string, lista: VigenciaTienda[], usuario: UsuarioAutenticado) {
    const elegida = await this.conNombreGuardado(grupo, { tipo: 'evento', nombre: evento });
    const nombre = nombreDe(elegida);
    const vigente = await this.vigente(grupo, elegida);
    if (!vigente)
      throw new NotFoundException(
        `No hay ${this.llamada(elegida, grupo.pais)} cargada: cárgala antes de darle vigencia.`,
      );

    const limpias = lista.map((v) => ({ codigo: v.codigo.trim(), desde: v.desde, hasta: v.hasta }));
    const errores = await this.erroresDeVigencias(grupo, elegida, limpias, new Set(vigente.items.map((t) => t.codigo)));
    if (errores.length) throw new BadRequestException(errores.slice(0, 30).join(' '));

    const tabla = this.def.tablaVigencias;
    const anteriores = [...(await this.leerVigencias(grupo, nombre)).values()];
    const { error: errorBorrar } = await this.supabase.admin
      .from(tabla)
      .delete()
      .eq('grupo_id', grupo.id)
      .eq('evento', nombre);
    if (errorBorrar) this.fallo(errorBorrar, 'guardar la vigencia del evento');
    if (limpias.length) {
      const filas = (vs: VigenciaTienda[]) =>
        vs.map((v) => ({
          grupo_id: grupo.id,
          evento: nombre,
          codigo: v.codigo,
          desde: v.desde,
          hasta: v.hasta,
          actualizado_por: usuario.email ?? 'desconocido',
          actualizado_en: new Date().toISOString(),
        }));
      const { error } = await this.supabase.admin.from(tabla).insert(filas(limpias));
      if (error) {
        // Que un fallo no deje el evento sin la vigencia que tenía
        if (anteriores.length) await this.supabase.admin.from(tabla).insert(filas(anteriores));
        this.fallo(error, 'guardar la vigencia del evento');
      }
    }

    this.auditoria.registrarCambio(
      {
        grupo: grupo.id,
        evento: nombre,
        [this.def.plural]: anteriores.map((v) => `${v.codigo} ${v.desde}–${v.hasta}`),
      },
      { grupo: grupo.id, evento: nombre, [this.def.plural]: limpias.map((v) => `${v.codigo} ${v.desde}–${v.hasta}`) },
    );
    return { evento: nombre, [this.def.plural]: limpias.length };
  }

  /**
   * Qué falla en la vigencia de un evento: un código repetido o que no está en
   * su versión (`enMalla`), un rango al revés o uno que se pisa con otro evento.
   */
  private async erroresDeVigencias(
    grupo: GrupoRef,
    elegida: MallaElegida,
    lista: VigenciaTienda[],
    enMalla: Set<string>,
  ): Promise<string[]> {
    const unidad = this.def.unidad;
    const nombre = nombreDe(elegida);
    const otras = (await this.todasLasVigencias(grupo)).filter((v) => v.evento !== nombre);
    const errores: string[] = [];
    const vistas = new Set<string>();
    for (const v of lista) {
      if (vistas.has(v.codigo)) errores.push(`La ${unidad} ${v.codigo} está dos veces.`);
      vistas.add(v.codigo);
      if (!enMalla.has(v.codigo))
        errores.push(`La ${unidad} ${v.codigo} no está en ${this.llamada(elegida, grupo.pais)}.`);
      if (v.desde > v.hasta)
        errores.push(`${v.codigo}: la vigencia empieza el ${v.desde}, después de acabar el ${v.hasta}.`);
      const pisa = otras.find((o) => o.codigo === v.codigo && o.desde <= v.hasta && v.desde <= o.hasta);
      if (pisa)
        errores.push(
          `${v.codigo}: del ${v.desde} al ${v.hasta} se pisa con el evento "${pisa.evento}" (${pisa.desde} al ${pisa.hasta}).`,
        );
    }
    return errores;
  }

  /** Retira un evento: sus cargas, su detalle y su vigencia */
  async retirarEvento(grupo: GrupoRef, evento: string) {
    const elegida = await this.conNombreGuardado(grupo, { tipo: 'evento', nombre: evento });
    const nombre = nombreDe(elegida);
    const { error: e1 } = await this.supabase.admin
      .from(this.def.tablaVigencias)
      .delete()
      .eq('grupo_id', grupo.id)
      .eq('evento', nombre);
    if (e1) this.fallo(e1, 'retirar el evento');
    // El detalle de cada carga se va con ella (on delete cascade)
    const { error: e2 } = await this.supabase.admin
      .from(this.def.tabla)
      .delete()
      .eq('grupo_id', grupo.id)
      .eq('tipo', 'evento')
      .eq('nombre', nombre);
    if (e2) this.fallo(e2, 'retirar el evento');
    this.auditoria.registrarCambio({ grupo: grupo.id, evento: nombre }, null);
    return { evento: nombre, retirado: true };
  }

  // ---------- Para quien calcula con ellas ----------

  /** La versión base vigente, ya interpretada y por código. Sin ella, `null` */
  async baseVigente(grupo: GrupoRef) {
    const vigente = await this.vigente(grupo, { tipo: 'regular' });
    if (!vigente) return null;
    const estructura = this.estructuraDe(grupo, vigente.cabecera);
    return {
      cabecera: this.datosDeCabecera(vigente.cabecera, grupo),
      porCodigo: new Map(vigente.items.map((t) => [t.codigo, this.def.interpretar(t, estructura)])),
    };
  }

  /** Los eventos del grupo con su versión vigente interpretada y la vigencia de cada código */
  async eventosConVigencia(grupo: GrupoRef): Promise<
    Array<{
      nombre: string;
      cargadoEn: string;
      porCodigo: Map<string, Interpretado>;
      vigencias: Map<string, VigenciaTienda>;
    }>
  > {
    const eventos = await this.eventos(grupo);
    return Promise.all(
      eventos.map(async (e) => {
        const nombre = e.nombre ?? '';
        const vigente = await this.vigente(grupo, { tipo: 'evento', nombre });
        const estructura = vigente ? this.estructuraDe(grupo, vigente.cabecera) : null;
        return {
          nombre,
          cargadoEn: e.cargadoEn,
          porCodigo: new Map((vigente?.items ?? []).map((t) => [t.codigo, this.def.interpretar(t, estructura)])),
          vigencias: await this.leerVigencias(grupo, nombre),
        };
      }),
    );
  }

  // ---------- Lectura ----------

  /**
   * El nombre del evento como ya está guardado: "cyber" y "Cyber" son el mismo,
   * y una carga nueva sigue con el nombre de siempre en vez de abrir otro.
   */
  protected async conNombreGuardado(grupo: GrupoRef, malla: MallaElegida): Promise<MallaElegida> {
    if (malla.tipo === 'regular') return malla;
    const nombre = malla.nombre?.trim();
    if (!nombre) throw new BadRequestException('Falta el nombre del evento: "Cyber", "Navidad"…');
    if (nombre.length > 60) throw new BadRequestException('El nombre del evento puede tener como mucho 60 caracteres.');
    if (NOMBRES_DE_LA_BASE.includes(nombre.toLowerCase())) {
      throw new BadRequestException(
        `"${nombre}" es la ${this.def.cosa} base (Valle en Chile, Regular en Perú): ponle otro nombre al evento.`,
      );
    }
    const { data, error } = await this.supabase.admin
      .from(this.def.tabla)
      .select('nombre')
      .eq('grupo_id', grupo.id)
      .eq('tipo', 'evento');
    if (error) this.fallo(error, 'leer los eventos');
    const existente = ((data ?? []) as Array<{ nombre: string | null }>)
      .map((f) => f.nombre)
      .find((n) => n?.toLowerCase() === nombre.toLowerCase());
    return { tipo: 'evento', nombre: existente ?? nombre };
  }

  /**
   * Todas las columnas: las de una base de antes no traen `etapas`, y pedirla
   * por nombre fallaría hasta correr su SQL.
   */
  private camposCabecera() {
    return '*';
  }

  /** La estructura de una versión: la suya si la guardó; si es de antes, la del grupo */
  protected estructuraDe(grupo: GrupoRef, cabecera: FilaCabecera): Estructura {
    if (cabecera.etapas?.length) return cabecera.etapas;
    return grupo.etapas?.length ? grupo.etapas : null;
  }

  private async cabecera(grupo: GrupoRef, malla: MallaElegida): Promise<FilaCabecera | null> {
    const { data, error } = await this.supabase.admin
      .from(this.def.tabla)
      .select(this.camposCabecera())
      .eq('grupo_id', grupo.id)
      .eq('tipo', malla.tipo)
      .eq('nombre', nombreDe(malla))
      .order('cargado_en', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) this.fallo(error, `leer la ${this.def.cosa}`);
    return (data as unknown as FilaCabecera | null) ?? null;
  }

  protected async vigente(
    grupo: GrupoRef,
    malla: MallaElegida,
  ): Promise<{ cabecera: FilaCabecera; items: Item[] } | null> {
    const cabecera = await this.cabecera(grupo, malla);
    if (!cabecera) return null;

    // Entero: una versión puede pasar de las 1000 filas que da PostgREST por consulta
    const { data, error } = await leerTodo<Record<string, unknown>>(
      (desde, hasta) =>
        this.supabase.admin
          .from(this.def.tablaDetalle)
          .select(this.def.camposDetalle)
          .eq('version_id', cabecera.id)
          .order('codigo', { ascending: true })
          .range(desde, hasta) as unknown as PromiseLike<{
          data: Record<string, unknown>[] | null;
          error: { code?: string; message?: string } | null;
        }>,
    );
    if (error) this.fallo(error, `leer el detalle de la ${this.def.cosa}`);
    return { cabecera, items: data.map((f) => this.def.deFila(f)) };
  }

  private async leerVigencias(grupo: GrupoRef, evento: string): Promise<Map<string, VigenciaTienda>> {
    const { data, error } = await leerTodo<VigenciaTienda>((desde, hasta) =>
      this.supabase.admin
        .from(this.def.tablaVigencias)
        .select('codigo, desde, hasta')
        .eq('grupo_id', grupo.id)
        .eq('evento', evento)
        .order('codigo', { ascending: true })
        .range(desde, hasta),
    );
    if (error) this.fallo(error, 'leer la vigencia del evento');
    return new Map(
      data.map((v) => [v.codigo, { codigo: v.codigo, desde: v.desde.slice(0, 10), hasta: v.hasta.slice(0, 10) }]),
    );
  }

  private async todasLasVigencias(grupo: GrupoRef): Promise<Array<VigenciaTienda & { evento: string }>> {
    const { data, error } = await leerTodo<VigenciaTienda & { evento: string }>((desde, hasta) =>
      this.supabase.admin
        .from(this.def.tablaVigencias)
        .select('evento, codigo, desde, hasta')
        .eq('grupo_id', grupo.id)
        .order('evento', { ascending: true })
        .order('codigo', { ascending: true })
        .range(desde, hasta),
    );
    if (error) this.fallo(error, 'leer la vigencia de los eventos');
    return data.map((v) => ({
      ...v,
      desde: v.desde.slice(0, 10),
      hasta: v.hasta.slice(0, 10),
    }));
  }

  /** El nombre que se enseña: el del evento, o el de la base según el país */
  protected nombreParaVer(m: MallaElegida, pais: string) {
    return m.tipo === 'regular' ? nombreBase(pais) : m.nombre;
  }

  protected datosDeCabecera(f: FilaCabecera, grupo: GrupoRef): CabeceraVersion & Record<P, number> {
    const estructura = this.estructuraDe(grupo, f);
    return {
      id: f.id,
      pais: f.pais,
      tipo: f.tipo,
      nombre: f.tipo === 'regular' ? nombreBase(f.pais) : (f.nombre ?? ''),
      archivo: f.archivo,
      [this.def.plural]: f[this.def.plural] as number,
      avisos: f.avisos ?? [],
      ...(estructura ? { etapas: [...estructura] } : {}),
      cargadoPor: f.cargado_por,
      cargadoEn: f.cargado_en,
    } as CabeceraVersion & Record<P, number>;
  }

  /**
   * Un fallo de Supabase, contado para quien lo lee.
   *
   * Si las tablas o columnas no existen todavía se dice tal cual: es lo que
   * pasa la primera vez, antes de ejecutar el SQL de este apartado.
   */
  protected fallo(error: { code?: string; message?: string }, accion: string): never {
    falloSupabase(this.logger, error, accion, FALTA_SQL_LEAD_TIME);
  }
}

/** Lo que se responde si faltan las tablas o columnas de lead time */
export const FALTA_SQL_LEAD_TIME =
  'Faltan tablas o columnas de lead time en Supabase: ejecuta docs/sql/supabase/05-lead-time.sql.';

/** La base se guarda siempre con el mismo nombre; la de un evento, con el suyo */
export function nombreDe(m: MallaElegida): string {
  return m.tipo === 'regular' ? NOMBRE_VALLE : m.nombre;
}
